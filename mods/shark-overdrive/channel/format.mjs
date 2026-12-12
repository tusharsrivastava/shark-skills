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

const PREFIX = 'Away mode is on: '
const LIST_LINE_MAX = 400

/** @param {string} iso */
const when = (iso) => {
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? escape(iso) : `<!date^${Math.floor(ms / 1000)}^{date_short_pretty} at {time}|${iso}>`
}

/** @param {string[]} texts */
const fields = (texts) => ({ type: 'section', fields: texts.map((text) => ({ type: 'mrkdwn', text })) })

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
  const repo = p.repo ? [`*Repository*\n${escape(p.repo.split('/').filter(Boolean).at(-1) ?? p.repo)}`] : []
  return {
    text: isStandby ? `Standby since ${p.since}: messages` : `Away mode since ${p.since}: escalations`,
    blocks: [
      header(isStandby ? ':large_blue_circle: Standby is on' : ':crescent_moon: Away mode is on'),
      fields([...repo, `*Since*\n${when(p.since)}`]),
      section('Questions and calls that need you come as replies in *this thread*.'),
      context('Reply *yes* to allow a call one time  ·  write your answer to a question  ·  run `/shark-presence off` at the terminal to end'),
    ],
  }
}

const COUNT_NAMES = { allow: 'Allowed', deny: 'Denied', reconsider: 'Reconsidered', escalate: 'Escalated', 'hard-deny': 'Hard denied', queued: 'Queued' }

/**
 * @typedef {{ at: string, tool: string, input: string, reason: string }} AwayCall
 * @param {string} title @param {AwayCall[]} calls
 */
const callList = (title, calls) => {
  const head = `*${title}*\n`
  if (calls.length === 0) return `${head}N/A`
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
      fields([`*Since*\n${since ? when(since) : 'not known'}`, `*Ended*\n${when(r.endedAt)}`, `*Length*\n${lengthOf(since, r.endedAt)}`]),
      fields(Object.entries(COUNT_NAMES).map(([key, name]) => `*${name}*\n${r.counts[key] ?? 0}`)),
      { type: 'divider' },
      section(callList('Queued calls', r.queued)),
      section(callList('Escalated calls', r.escalated)),
      context(':page_facing_up: The full report is attached as a Markdown file.'),
    ],
  }
}
