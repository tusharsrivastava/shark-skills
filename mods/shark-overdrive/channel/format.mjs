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
