// @ts-check
/** What the daemon does with the Slack events: posts, thread replies, and the catch-up after a reconnect. */
import { tsAfter } from './daemon-shared.mjs'
import { escalationReplyMessage, requestMessage } from './format.mjs'

/** @typedef {import('./daemon-shared.mjs').Routing} Routing */

/** @param {Routing} routing */
const allowedUsers = (routing) => (routing.owner ? [routing.owner, ...routing.allow] : routing.allow)
/** @param {Routing} routing @param {string} user */
const isAllowed = (routing, user) => allowedUsers(routing).includes(user)

/**
 * Makes the Slack event handling of one daemon.
 *
 * @param {object} ctx
 * @param {any} ctx.threads - The thread service module.
 * @param {any} ctx.store - The thread store.
 * @param {(event: string, fields?: Record<string, unknown>) => void} ctx.log - The daemon log.
 * @param {() => Promise<Routing> | Routing} ctx.getRouting - The current routing.
 * @param {ReturnType<typeof import('./slack-out.mjs').createSlackOut>} ctx.out - The Slack output.
 * @param {ReturnType<typeof import('./daemon-ops.mjs').createSessions>} ctx.live - The session registry functions.
 * @returns `onMessage`, `catchUp` and `learnSelf`, which reads the bot user one time.
 */
export function createSlackEvents({ threads, store, log, getRouting, out, live }) {
  const { api, postQuietly, ownerDm } = out
  const { pushTo, sessionOfRepo, standbyOfRepo } = live

  /** @type {Set<string>} */
  const seen = new Set()
  /** @type {string | undefined} */
  let selfUser

  async function learnSelf() {
    selfUser ??= (await api('auth.test', 'bot')).user_id
  }

  /** @param {string} channel */
  function cursorOf(channel) {
    return /** @type {string | undefined} */ (threads.fold(store).cursors?.[channel])
  }

  /** @param {string} channel @param {string} ts */
  function advanceCursor(channel, ts) {
    const current = cursorOf(channel)
    if (!current || tsAfter(ts, current)) threads.record(store, { type: 'cursor', channel, ts })
  }

  /** @param {any} event @param {Routing} routing @returns {string | null} The drop reason, or null. */
  function dropReason(event, routing) {
    const isDm = event.channel_type === 'im'
    if (isDm ? !('dm' in routing.channels) || !isAllowed(routing, event.user) : !(event.channel in routing.channels))
      return 'channel'
    if (event.bot_id || event.subtype || (selfUser && event.user === selfUser)) return 'bot-or-edit'
    return null
  }

  /** @param {any} event */
  async function onMessage(event) {
    const routing = await getRouting()
    const key = `${event.channel}:${event.ts}`
    const reason = dropReason(event, routing)
    if (reason) return log('slack.drop', { reason, channel: event.channel, ts: event.ts })
    if (seen.has(key)) return
    seen.add(key)
    if (seen.size > 2000) seen.delete(/** @type {string} */ (seen.values().next().value))
    advanceCursor(event.channel, event.ts)
    const isReply = event.thread_ts && event.thread_ts !== event.ts
    log('slack.event', { channel: event.channel, user: event.user, ts: event.ts, reply: Boolean(isReply), text: event.text })
    if (isReply) return onReply(event, routing)
    const dm = event.channel_type === 'im'
    const repo = routing.channels[dm ? 'dm' : event.channel]
    const result = threads.onPost(store, { repo, channel: event.channel, thread: event.ts, user: event.user, text: event.text ?? '' })
    const target = standbyOfRepo(repo)
    if (target) pushTo(target, { ...result, push: 'post', channel: event.channel, user: event.user, thread: event.ts, text: event.text })
  }

  /** @param {string} text */
  const withoutBotMention = (text) => (selfUser ? text.split(`<@${selfUser}>`).join('').trim() : text.trim())

  /** @param {any} event @param {Routing} routing */
  async function onReply(event, routing) {
    const reply = { channel: event.channel, thread: event.thread_ts, user: event.user, text: withoutBotMention(event.text ?? ''), ts: event.ts }
    const result = threads.onThreadReply(store, reply, { approvers: routing.approvers, allow: allowedUsers(routing) })
    const state = threads.fold(store)
    const holder = state.requests[result.request ?? result.id] ?? state.escalations[result.escalation ?? result.id]
    log('slack.reply', { channel: event.channel, kind: result.kind, target: holder?.id })
    const handler = replyHandlers[/** @type {keyof typeof replyHandlers} */ (result.kind)]
    return handler?.({ event, reply, result, holder })
  }

  /** @typedef {{ event: any, reply: any, result: any, holder: any }} ReplyCase */

  /** @param {ReplyCase} c */
  async function replyNotApprover({ event }) {
    return postQuietly(event.channel, event.thread_ts, requestMessage.notApprover(await getRouting()))
  }

  /** @param {ReplyCase} c */
  async function replyApproved({ event, result, holder }) {
    await postQuietly(event.channel, event.thread_ts, requestMessage.approved(event))
    const target = sessionOfRepo(holder?.repo)
    const limit = (await getRouting()).parallel
    if (!target || !threads.claim(store, { target: holder.id, session: target, limit }).claimed) return false
    return pushTo(target, { ...result, push: 'approved', channel: event.channel, thread: event.thread_ts })
  }

  /** @param {ReplyCase} c */
  function replyRetriage({ reply, result, holder }) {
    const target = sessionOfRepo(holder?.repo)
    return target && pushTo(target, { ...result, ...reply, push: 'reply' })
  }

  /** @param {ReplyCase} c */
  function replyForward({ event, reply, result, holder }) {
    if (result.sessionGone) return postQuietly(event.channel, event.thread_ts, requestMessage.noWorker())
    if (holder?.claimedBy) pushTo(holder.claimedBy, { ...result, ...reply, push: 'reply' })
    const isGranted = result.kind === 'granted'
    if (!isGranted && result.target !== 'escalation') return
    const { kind, tool, id: escalation } = holder
    return postQuietly(event.channel, event.thread_ts, escalationReplyMessage({ kind, tool, escalation, user: event.user, words: reply.text, isGranted }))
  }

  const replyHandlers = {
    'not-approver': replyNotApprover,
    approved: replyApproved,
    retriage: replyRetriage,
    direction: replyForward,
    granted: replyForward,
  }

  /** @param {string} channel @param {boolean} isDm */
  async function catchUpChannel(channel, isDm) {
    const since = cursorOf(channel)
    if (!since) return 0
    const history = await api('conversations.history', 'bot', { channel, oldest: since }, 'GET')
    /** @type {any[]} */
    const missed = [...history.messages]
    for (const m of history.messages) {
      if (!m.reply_count) continue
      const replies = await api('conversations.replies', 'bot', { channel, ts: m.thread_ts ?? m.ts, oldest: since }, 'GET')
      missed.push(...replies.messages.filter((/** @type {any} */ r) => r.ts !== (m.thread_ts ?? m.ts)))
    }
    const fresh = missed.filter((m) => tsAfter(m.ts, since)).sort((a, b) => (tsAfter(a.ts, b.ts) ? 1 : -1))
    for (const m of fresh) await onMessage({ channel_type: isDm ? 'im' : 'channel', ...m, channel })
    log('slack.catch_up', { channel, since, events: fresh.length })
    return fresh.length
  }

  async function catchUp() {
    const routing = await getRouting()
    const dm = await ownerDm().catch(() => undefined)
    const channels = Object.keys(routing.channels).filter((c) => c !== 'dm')
    for (const channel of dm ? [...channels, dm] : channels) {
      try {
        await catchUpChannel(channel, channel === dm)
      } catch (err) {
        log('slack.catch_up_failed', { channel, error: String(err) })
      }
    }
  }

  return { onMessage, catchUp, learnSelf }
}
