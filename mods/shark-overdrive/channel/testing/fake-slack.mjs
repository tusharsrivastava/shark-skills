// @ts-check
import { createServer } from 'node:http'

export const BOT_TOKEN = 'xoxb-test-bot-token'
export const APP_TOKEN = 'xapp-test-app-token'

/**
 * Starts a fake Slack: an http server for the Web API and a fake `WebSocket` class for Socket Mode.
 *
 * @returns The fake: `base`, `WebSocket`, `posts`, `acks`, `history`, `emit`, `disconnect`, `breakConnection`, `close`.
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

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const method = url.pathname.slice(1)
    calls.push({ method, auth: req.headers.authorization, query: url.search })
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      /** @param {any} value */
      const send = (value) => res.end(JSON.stringify({ ok: true, ...value }))
      if (method === 'auth.test') return send({ user_id: 'UBOT' })
      if (method === 'apps.connections.open') return send({ url: `wss://fake/${++opens}` })
      if (method === 'conversations.open') return send({ channel: { id: `D${JSON.parse(body).users}` } })
      if (method === 'chat.postMessage') {
        const post = JSON.parse(body)
        posts.push(post)
        return send({ channel: post.channel, ts: `1800000000.${String(posts.length).padStart(6, '0')}` })
      }
      const channel = url.searchParams.get('channel') ?? ''
      if (method === 'conversations.history') return send({ messages: history[channel] ?? [] })
      if (method === 'conversations.replies') return send({ messages: replies[url.searchParams.get('ts') ?? ''] ?? [] })
      res.end(JSON.stringify({ ok: false, error: 'unknown_method' }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)))
  const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`

  let envelopeCount = 0
  return {
    base,
    WebSocket: /** @type {typeof WebSocket} */ (/** @type {unknown} */ (FakeSocket)),
    posts,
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
