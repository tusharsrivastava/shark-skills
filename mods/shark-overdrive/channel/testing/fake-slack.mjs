// @ts-check
import { createServer } from 'node:http'

export const BOT_TOKEN = 'xoxb-test-bot-token'
export const APP_TOKEN = 'xapp-test-app-token'

/**
 * Starts a fake Slack: an http server for the Web API and a fake `WebSocket` class for Socket Mode.
 *
 * @returns The fake: `base`, `WebSocket`, `posts`, `uploads`, `completes`, `refused`, `acks`, `history`, `emit`, `disconnect`, `breakConnection`, `close`.
 */
export async function startFakeSlack() {
  /** @type {Array<Record<string, any>>} */
  const posts = []
  /** @type {Array<{ method: string, auth: string | undefined, query: string }>} */
  const calls = []
  /** @type {Record<string, any[]>} */
  const history = {}
  /** @type {Record<string, any[]>} */
  const replies = {}
  /** @type {string[]} */
  const acks = []
  /** @type {Array<{ id: string, bytes: string }>} */
  const uploads = []
  /** @type {Array<Record<string, any>>} */
  const completes = []
  /** @type {Set<string>} Web API methods that answer `ok: false`. */
  const refused = new Set()
  let base = ''
  let opens = 0
  /** @type {FakeSocket | undefined} */
  let current

  class FakeSocket {
    /** @type {Record<string, Array<(e: any) => void>>} */
    #listeners = {}
    /** @param {string} url */
    constructor(url) {
      this.url = url
      current = this
      setTimeout(() => {
        this.fire('open', {})
        this.fire('message', { data: JSON.stringify({ type: 'hello' }) })
      }, 1)
    }
    /** @param {string} type @param {(e: any) => void} fn */
    addEventListener(type, fn) {
      ;(this.#listeners[type] ??= []).push(fn)
    }
    /** @param {string} type @param {any} event */
    fire(type, event) {
      for (const fn of this.#listeners[type] ?? []) fn(event)
    }
    /** @param {string} data */
    send(data) {
      acks.push(JSON.parse(data).envelope_id)
    }
    close() {
      if (current === this) current = undefined
      queueMicrotask(() => this.fire('close', {}))
    }
  }

  /** @type {Record<string, (body: string, url: URL) => Record<string, unknown>>} */
  const routes = {
    'auth.test': () => ({ user_id: 'UBOT' }),
    'apps.connections.open': () => ({ url: `wss://fake/${++opens}` }),
    'conversations.open': (body) => ({ channel: { id: `D${JSON.parse(body).users}` } }),
    'chat.postMessage': (body) => {
      const post = JSON.parse(body)
      posts.push(post)
      return { channel: post.channel, ts: `1800000000.${String(posts.length).padStart(6, '0')}` }
    },
    'files.getUploadURLExternal': (body) => {
      const form = new URLSearchParams(body)
      const id = `F${uploads.length + 1}`
      return { upload_url: `${base}/upload/${id}`, file_id: id, filename: form.get('filename'), length: form.get('length') }
    },
    'files.completeUploadExternal': (body) => {
      const complete = JSON.parse(body)
      completes.push(complete)
      return { files: complete.files }
    },
    'conversations.history': (_body, url) => ({ messages: history[url.searchParams.get('channel') ?? ''] ?? [] }),
    'conversations.replies': (_body, url) => ({ messages: replies[url.searchParams.get('ts') ?? ''] ?? [] }),
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const method = url.pathname.slice(1)
    calls.push({ method, auth: req.headers.authorization, query: url.search })
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      if (url.pathname.startsWith('/upload/')) {
        uploads.push({ id: url.pathname.slice('/upload/'.length), bytes: body })
        res.end('OK - 1')
        return
      }
      const route = Object.hasOwn(routes, method) ? routes[method] : null
      if (refused.has(method)) res.end(JSON.stringify({ ok: false, error: 'missing_scope' }))
      else res.end(JSON.stringify(route ? { ok: true, ...route(body, url) } : { ok: false, error: 'unknown_method' }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)))
  base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`

  let envelopeCount = 0
  return {
    base,
    WebSocket: /** @type {typeof WebSocket} */ (/** @type {unknown} */ (FakeSocket)),
    posts,
    uploads,
    completes,
    refused,
    calls,
    acks,
    history,
    replies,
    get opens() {
      return opens
    },
    /** @param {string} type @param {any} [payload] */
    emit(type, payload) {
      current?.fire('message', { data: JSON.stringify({ envelope_id: `env-${++envelopeCount}`, type, payload }) })
    },
    /** @param {Record<string, any>} event */
    message(event) {
      this.emit('events_api', { event: { type: 'message', channel_type: 'channel', ...event } })
    },
    disconnect() {
      current?.fire('message', { data: JSON.stringify({ type: 'disconnect', reason: 'refresh_requested' }) })
    },
    breakConnection() {
      current?.close()
    },
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
