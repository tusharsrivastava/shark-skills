/** Slack Block Kit messages of the channel daemon: pure functions, no I/O. */

const HEADER_MAX = 150
const SECTION_MAX = 3000
const CUT_MARK = '…'

/** @param {string} text @param {number} max */
const cut = (text, max) => (text.length <= max ? text : `${text.slice(0, max - CUT_MARK.length)}${CUT_MARK}`)

/** @param {string} text */
const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** @param {string} text */
const header = (text) => ({ type: 'header', text: { type: 'plain_text', text: cut(text, HEADER_MAX) } })

/** @param {string} text */
const section = (text) => ({ type: 'section', text: { type: 'mrkdwn', text: cut(text, SECTION_MAX) } })

/** @param {string} text */
const context = (text) => ({ type: 'context', elements: [{ type: 'mrkdwn', text }] })

/** @param {string} text */
const codeBlock = (text) => `\`\`\`${cut(escape(text).replace(/```/g, "'''"), SECTION_MAX - 6)}\`\`\``

/**
 * @typedef {{ question?: string, options?: { label?: string, description?: string }[] }} Question
 * @param {Question} q
 */
const questionBody = (q) => {
  const options = (q.options ?? []).map((o, at) => `• *${String.fromCharCode(97 + at)})* ${escape(o.label ?? '')}${o.description ? `: ${escape(o.description)}` : ''}`)
  return [`*${escape(q.question ?? '')}*`, ...options].join('\n')
}

/** @param {unknown} input */
const questionsOf = (input) => {
  const list = /** @type {{ questions?: unknown }} */ (input ?? {}).questions
  return Array.isArray(list) ? /** @type {Question[]} */ (list) : []
}

/** @param {unknown} input */
const inputText = (input) => {
  const command = /** @type {{ command?: unknown }} */ (input ?? {}).command
  return typeof command === 'string' ? command : JSON.stringify(input ?? null, null, 2)
}

/**
 * Builds the Slack message of one escalation: Block Kit blocks and the plain text that a notification shows.
 *
 * @param {{ escalation: string, kind?: string, tool: string, input: unknown, reason: string }} e - The escalation.
 * @returns `{ text, blocks }` for `chat.postMessage`.
 * @example
 * escalationMessage({ escalation: 'E-1', tool: 'Bash', input: { command: 'ls' }, reason: 'r' }).blocks[0].text.text // 'Approval needed: Bash'
 */
export function escalationMessage(e) {
  if (e.kind === 'question') {
    const questions = questionsOf(e.input)
    const bodies = questions.length > 0 ? questions.map(questionBody) : [escape(e.reason)]
    const first = questions[0]?.question ?? e.reason.split('\n')[0] ?? ''
    return {
      text: `Question from the agent (${e.escalation}): ${first} Reply with your answer.`,
      blocks: [header('Question from the agent'), ...bodies.map(section), context(`Reply in this thread with your answer.  ·  ${e.escalation}`)],
    }
  }
  return {
    text: `Approval needed: ${e.tool} (${e.escalation}). ${e.reason} Reply "yes" to allow this call one time.`,
    blocks: [header(`Approval needed: ${e.tool}`), section(escape(e.reason)), section(codeBlock(inputText(e.input))), context(`Reply *yes* to allow this call one time.  ·  ${e.escalation}`)],
  }
}

/**
 * Gives the name of an attached file, as its Slack card shows it.
 *
 * @param {{ request?: string, label?: string, at: number }} f - The request of the thread, the first word of the name, and the time in ms.
 * @returns The name with the request and the local time, or with the local date and time when there is no request.
 * @example attachmentName({ request: 'R-1', at }) // 'answer-R-1-0905.md'
 */
export function attachmentName({ request, label = 'answer', at }) {
  const d = new Date(at)
  const two = (/** @type {number} */ n) => String(n).padStart(2, '0')
  const subject = request ?? `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
  return `${label}-${subject}-${two(d.getHours())}${two(d.getMinutes())}.md`
}

export const NO_WORKER_NOTICE = 'No active worker is available to pick it up right away; it will be picked up soon.'

/** @param {string[]} users */
const mentions = (users) => users.map((u) => `<@${u}>`).join(', ')

/**
 * The messages of a team request, one function for each step. Each gives `{ text, blocks }` for `chat.postMessage`.
 *
 * @example requestMessage.approved({ user: 'U1' }).text // 'Approved by <@U1>. Working.'
 */
export const requestMessage = {
  /** @param {{ request: string, kind: string, estimate?: string, reason?: string, approvers: string[] }} t */
  triaged: ({ request, kind, estimate = '?', reason = '', approvers }) => ({
    text: `${kind}, estimate ${estimate}. ${reason}\nReply "approved" (approvers: ${mentions(approvers)}).`,
    blocks: [
      section(`:inbox_tray: *New request triaged*  ·  ${escape(kind)}, estimate *${escape(estimate)}*\n${escape(reason)}`.trimEnd()),
      context(`Reply *approved* to start  ·  approvers: ${mentions(approvers)}  ·  ${request}`),
    ],
  }),
  /** @param {{ user: string }} a */
  approved: (a) => ({ text: `Approved by <@${a.user}>. Working.`, blocks: [section(`:white_check_mark: *Approved* by <@${a.user}>. Working on it.`)] }),
  /** @param {{ approvers: string[] }} a */
  notApprover: (a) => ({
    text: 'Only an approver can approve.',
    blocks: [section(`:lock: *Only an approver can approve.*${a.approvers.length > 0 ? ` Ask ${mentions(a.approvers)}.` : ''}`)],
  }),
  /** @param {{ denial: string, reason?: string }} d */
  denied: ({ denial, reason = '' }) => ({ text: `Denied: ${denial}. ${reason}`, blocks: [section(`:no_entry: *Denied:* ${escape(denial)}.\n${escape(reason)}`.trimEnd())] }),
  expired: () => ({ text: 'Expired: no approval in 24 h.', blocks: [section(':hourglass: *Expired:* no approval in 24 h. Post again to restart.')] }),
  restarted: () => ({
    text: 'Session restarted; approve again to continue.',
    blocks: [section(':arrows_counterclockwise: *Session restarted.* Reply *approved* again to continue.')],
  }),
  noWorker: () => ({ text: NO_WORKER_NOTICE, blocks: [section(':zzz: *No worker is free now.* Your reply is kept, and a session picks it up when it starts.')] }),
  /** @param {{ request: string, summary: string }} d */
  done: (d) => ({ text: `Done: ${d.summary}`, blocks: [section(`:tada: *Done:* ${escape(d.summary)}`), context(d.request)] }),
}

const WORDS_MAX = 300
const NO_WORD = /^\s*(no|nope|deny|denied|don['’]?t|do not)\b/i

/** Escapes a text that came from Slack: Slack sends `<` as `&lt;`, and a mention as `<@U1>`. @param {string} text */
const fromSlack = (text) => escape(text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'))

/** @param {{ kind?: string, tool: string, user: string, words: string, isGranted?: boolean }} r */
const replyLook = (r) => {
  if (r.isGranted) return { icon: ':white_check_mark:', title: 'Allowed one time:', body: `\`${r.tool}\` by <@${r.user}>` }
  if (r.kind === 'question') return { icon: ':speech_balloon:', title: 'Answer received:', body: fromSlack(cut(r.words, WORDS_MAX)) }
  if (NO_WORD.test(r.words)) return { icon: ':no_entry:', title: 'Not allowed:', body: `\`${r.tool}\`. Your words go to the agent.` }
  return { icon: ':speech_balloon:', title: 'Received.', body: 'Your words go to the agent. The call still waits for *yes*.' }
}

/**
 * Builds the confirmation of an owner reply to an escalation.
 *
 * @param {{ kind?: string, tool: string, user: string, escalation: string, words: string, isGranted?: boolean }} r - The escalation, the reply, and whether the reply allowed the call.
 * @returns `{ text, blocks }` for `chat.postMessage`.
 * @example
 * escalationReplyMessage({ tool: 'Bash', user: 'U1', escalation: 'E-1', words: 'no' }).text // 'Not allowed: `Bash`. Your words go to the agent.'
 */
export function escalationReplyMessage(r) {
  const { icon, title, body } = replyLook(r)
  return { text: `${title} ${body}`, blocks: [section(`${icon} *${title}* ${body}`), context(r.escalation)] }
}

const PREFIX = 'Away mode is on: '
const LIST_LINE_MAX = 400

/** @param {string} iso */
const when = (iso) => {
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? escape(iso) : `<!date^${Math.floor(ms / 1000)}^{date_short_pretty} at {time}|${iso}>`
}

/** @param {string} since @param {string} ended */
const lengthOf = (since, ended) => {
  const minutes = Math.round((Date.parse(ended) - Date.parse(since)) / 60_000)
  if (!Number.isFinite(minutes) || minutes < 0) return 'not known'
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

/**
 * Builds the root message of the DM thread of an away or standby period.
 *
 * @param {{ since: string, period?: string, repo?: string }} p - The period start, `standby` for a standby period, and the repository path of the session.
 * @returns `{ text, blocks }`; the text is the same as before the blocks.
 * @example
 * periodRootMessage({ since: 'T1', period: 'standby' }).text // 'Standby since T1: messages'
 */
export function periodRootMessage(p) {
  const isStandby = p.period === 'standby'
  const repo = p.repo ? [`*${escape(p.repo.split('/').filter(Boolean).at(-1) ?? p.repo)}*`] : []
  return {
    text: isStandby ? `Standby since ${p.since}: messages` : `Away mode since ${p.since}: escalations`,
    blocks: [
      header(isStandby ? ':large_blue_circle: Standby is on' : ':crescent_moon: Away mode is on'),
      section([...repo, `since ${when(p.since)}`].join('  ·  ')),
      section('Questions and calls that need you come as replies in *this thread*.'),
      context('Reply *yes* to allow a call one time  ·  write your answer to a question  ·  run `/shark-presence off` at the terminal to end'),
    ],
  }
}

const COUNT_NAMES = { allow: ':white_check_mark: # allowed', deny: ':no_entry: # denied', reconsider: ':repeat: # reconsidered', escalate: ':mega: # escalated', 'hard-deny': ':no_entry_sign: # hard denied', queued: ':hourglass: # queued' }

/**
 * @typedef {{ at: string, tool: string, input: string, reason: string }} AwayCall
 * @param {string} title @param {AwayCall[]} calls
 */
const callList = (title, calls) => {
  if (calls.length === 0) return `*${title}:* N/A`
  const head = `*${title}*\n`
  const lines = calls.map((c) => cut(`• ${when(c.at)}  \`${escape(c.tool)}\`  \`${escape(c.input).replace(/`/g, "'")}\`\n    ${escape(c.reason.startsWith(PREFIX) ? c.reason.slice(PREFIX.length) : c.reason)}`, LIST_LINE_MAX))
  const kept = []
  let size = head.length
  for (const line of lines) {
    if (size + line.length + 40 > SECTION_MAX) break
    kept.push(line)
    size += line.length + 1
  }
  const rest = lines.length - kept.length
  return `${head}${kept.join('\n')}${rest > 0 ? `\n_and ${rest} more in the attached report_` : ''}`
}

/**
 * Builds the message of the report when an away period ends.
 *
 * @param {{ since?: string, endedAt: string, counts: Record<string, number>, queued: AwayCall[], escalated: AwayCall[] }} r - The report of `away.mjs off --json`.
 * @returns `{ text, blocks }` for `chat.postMessage`.
 * @example
 * awayReportMessage(report).blocks[0].text.text // ':sunrise: Away mode ended'
 */
export function awayReportMessage(r) {
  const since = r.since ?? ''
  return {
    text: `Away mode ended: ${r.counts.allow ?? 0} allowed, ${r.counts.queued ?? 0} queued, ${r.counts.escalate ?? 0} escalated.`,
    blocks: [
      header(':sunrise: Away mode ended'),
      section(`${since ? when(since) : 'not known'} → ${when(r.endedAt)}  ·  ${lengthOf(since, r.endedAt)}`),
      section(Object.entries(COUNT_NAMES).map(([key, name]) => name.replace('#', String(r.counts[key] ?? 0))).join('  ·  ')),
      { type: 'divider' },
      section(callList('Queued calls', r.queued)),
      section(callList('Escalated calls', r.escalated)),
    ],
  }
}
