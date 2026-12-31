// @ts-check
/** What the daemon sends to Slack: Web API calls, messages, file uploads and the owner DM. */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { OpError, TEXT_MAX } from './daemon-shared.mjs'
import { attachmentName } from './format.mjs'

/**
 * Makes the Slack output of one daemon.
 *
 * @param {object} ctx
 * @param {string} ctx.home - The data folder. Long texts and attachments are kept there.
 * @param {string} ctx.slackBase - The Slack Web API base URL.
 * @param {(kind: 'bot' | 'app') => Promise<string>} ctx.readToken - The token source.
 * @param {() => number} ctx.now - The clock in milliseconds.
 * @param {(event: string, fields?: Record<string, unknown>) => void} ctx.log - The daemon log.
 * @param {string[]} ctx.secrets - The tokens that the log hides. Each token used is added.
 * @param {any} ctx.threads - The thread service module.
 * @param {any} ctx.store - The thread store.
 * @param {() => Promise<import('./daemon-shared.mjs').Routing> | import('./daemon-shared.mjs').Routing} ctx.getRouting - The current routing.
 * @returns `api`, `postMessage`, `postWithAttachment`, `deliver`, `postQuietly` and `ownerDm`.
 */
export function createSlackOut({ home, slackBase, readToken, now, log, secrets, threads, store, getRouting }) {
  /** @param {string} method @param {'bot' | 'app'} kind @param {Record<string, unknown>} [args] @param {'GET' | 'POST' | 'FORM'} [verb] */
  async function api(method, kind, args = {}, verb = 'POST') {
    const token = await readToken(kind)
    if (!secrets.includes(token)) secrets.push(token)
    const headers = { Authorization: `Bearer ${token}` }
    const form = new URLSearchParams(/** @type {any} */ (args))
    const res =
      verb === 'GET'
        ? await fetch(`${slackBase}/${method}?${form}`, { headers })
        : await fetch(`${slackBase}/${method}`, {
            method: 'POST',
            headers: { ...headers, 'Content-Type': verb === 'FORM' ? 'application/x-www-form-urlencoded' : 'application/json; charset=utf-8' },
            body: verb === 'FORM' ? form : JSON.stringify(args),
          })
    const body = /** @type {any} */ (await res.json())
    if (!body.ok) throw new OpError('slack', `${method}: ${body.error ?? res.status}`)
    return body
  }

  /** @param {string} text */
  function cutText(text) {
    if (text.length <= TEXT_MAX) return text
    const path = join(home, `long-${now()}.txt`)
    writeFileSync(path, text, { mode: 0o600 })
    const tail = `\n(cut; full text in ${path})`
    return text.slice(0, TEXT_MAX - tail.length) + tail
  }

  /** @param {string} channel @param {string | undefined} thread @param {string} text @param {unknown[]} [blocks] Block Kit blocks; `text` is then the notification text. */
  async function postMessage(channel, thread, text, blocks) {
    const body = await api('chat.postMessage', 'bot', { channel, text: cutText(text), ...(thread ? { thread_ts: thread } : {}), ...(blocks ? { blocks } : {}) })
    log('slack.post', { channel, thread, ts: body.ts, text })
    return { channel: /** @type {string} */ (body.channel ?? channel), ts: /** @type {string} */ (body.ts) }
  }

  /**
   * Uploads `content` as a file into a thread; the file's message is `message.blocks`, else `message.text`. The bot token goes only to Slack's API, never to the upload URL.
   * @param {string} channel @param {string} thread @param {{ text: string, blocks?: unknown[] }} message @param {string} name @param {string} content
   */
  async function uploadFile(channel, thread, message, name, content) {
    const bytes = Buffer.from(content, 'utf8')
    const target = await api('files.getUploadURLExternal', 'bot', { filename: name, length: bytes.length }, 'FORM')
    const sent = await fetch(target.upload_url, { method: 'POST', body: bytes })
    if (!sent.ok) throw new OpError('slack', `upload: ${sent.status}`)
    await api('files.completeUploadExternal', 'bot', { files: [{ id: target.file_id, title: name }], channel_id: channel, thread_ts: thread, ...(message.blocks ? { blocks: JSON.stringify(message.blocks) } : { initial_comment: message.text.slice(0, TEXT_MAX) }) })
    return /** @type {string} */ (target.file_id)
  }

  /**
   * Posts a message with the full answer as a file. The answer is kept in the home folder first; when the upload fails, the message goes out with that path.
   * @param {string} channel @param {string | undefined} thread @param {{ text: string, blocks?: unknown[] }} message The text, and the Block Kit blocks that replace it when given.
   * @param {string} content @param {string} [label] The first word of the file name. Default `answer`.
   */
  async function postWithAttachment(channel, thread, message, content, label) {
    const request = Object.values(threads.fold(store).requests).find((/** @type {any} */ r) => r.channel === channel && r.thread === thread)?.id
    const name = attachmentName({ request, label, at: now() })
    const path = join(home, `${now()}-${name}`)
    writeFileSync(path, content, { mode: 0o600 })
    try {
      if (!thread) throw new OpError('bad-args', 'an attachment needs a thread')
      const file = await uploadFile(channel, thread, message, name, content)
      log('slack.upload', { channel, thread, file, name })
      return { channel, file }
    } catch (err) {
      log('slack.upload_failed', { channel, thread, error: String(err), path })
      const { text, blocks } = message
      if (blocks) return postMessage(channel, thread, text, [...blocks, { type: 'context', elements: [{ type: 'mrkdwn', text: `:page_facing_up: The upload failed; full report: \`${path}\`` }] }])
      return postMessage(channel, thread, `${text}\n(full text: ${path})`)
    }
  }

  /** @param {string} channel @param {string | undefined} thread @param {string} text @param {string | undefined} attachment */
  const deliver = (channel, thread, text, attachment) =>
    attachment ? postWithAttachment(channel, thread, { text }, attachment) : postMessage(channel, thread, text)

  /** @param {string | undefined} channel @param {string | undefined} thread @param {{ text: string, blocks?: unknown[] }} message */
  async function postQuietly(channel, thread, message) {
    if (!channel) return
    try {
      await postMessage(channel, thread, message.text, message.blocks)
    } catch (err) {
      log('slack.post_failed', { channel, error: String(err) })
    }
  }

  /** @type {Map<string, string>} */
  const dmOf = new Map()
  /** @returns {Promise<string | undefined>} The channel ID of the owner DM, opened once for each owner. */
  async function ownerDm() {
    const { owner } = await getRouting()
    if (!owner) return undefined
    if (!dmOf.has(owner)) dmOf.set(owner, (await api('conversations.open', 'bot', { users: owner })).channel.id)
    return dmOf.get(owner)
  }

  return { api, postMessage, postWithAttachment, deliver, postQuietly, ownerDm }
}
