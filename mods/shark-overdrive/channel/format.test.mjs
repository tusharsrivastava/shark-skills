import assert from 'node:assert/strict'
import { test } from 'node:test'

import { awayReportMessage, escalationMessage, periodRootMessage } from './format.mjs'

// Task T-20261211-1146: an escalation showed the raw JSON of the call (live, E-mxjh8kse in the thread of R-mxjeyi9y).
const QUESTION = {
  escalation: 'E-1',
  kind: 'question',
  tool: 'AskUserQuestion',
  input: { questions: [{ question: 'Which store?', header: 'Store', options: [{ label: 'Postgres', description: 'the main one' }, { label: 'SQLite' }] }] },
  reason: 'The agent asks: Which store?\na) Postgres: the main one\nb) SQLite',
}

const blockText = (message) => JSON.stringify(message.blocks)

test('a question has a header, the question in bold, the options as a list, and no raw JSON', () => {
  const m = escalationMessage(QUESTION)
  assert.equal(m.blocks[0].type, 'header')
  assert.equal(m.blocks[0].text.text, 'Question from the agent')
  const body = m.blocks[1].text.text
  assert.match(body, /^\*Which store\?\*/)
  assert.match(body, /• \*a\)\* Postgres: the main one/)
  assert.match(body, /• \*b\)\* SQLite/)
  assert.doesNotMatch(blockText(m), /"questions"|\{\\"/)
})

test('a question ends with how to answer and the escalation id; the fallback text names both', () => {
  const m = escalationMessage(QUESTION)
  assert.equal(m.blocks.at(-1).type, 'context')
  assert.match(m.blocks.at(-1).elements[0].text, /Reply in this thread with your answer\..*E-1/)
  assert.match(m.text, /Question from the agent \(E-1\)/)
  assert.match(m.text, /Which store\?/)
})

test('a question without a questions list shows the reason text', () => {
  const m = escalationMessage({ ...QUESTION, input: { q: 1 } })
  assert.match(m.blocks[1].text.text, /The agent asks: Which store\?/)
})

const CALL = { escalation: 'E-2', kind: 'call', tool: 'Bash', input: { command: 'rm -rf build', description: 'clean' }, reason: 'The away judge could not decide: the owner must.' }

test('a call has a header with the tool, the reason, the command in a code block, and the yes rule', () => {
  const m = escalationMessage(CALL)
  assert.equal(m.blocks[0].text.text, 'Approval needed: Bash')
  assert.equal(m.blocks[1].text.text, 'The away judge could not decide: the owner must.')
  assert.equal(m.blocks[2].text.text, '```rm -rf build```')
  assert.match(m.blocks.at(-1).elements[0].text, /Reply \*yes\* to allow this call one time\..*E-2/)
  assert.match(m.text, /Reply "yes" to allow this call one time\./)
})

test('a call of another tool shows its input as indented JSON in a code block', () => {
  const m = escalationMessage({ ...CALL, tool: 'Write', input: { file_path: '/a', content: 'x' } })
  assert.equal(m.blocks[2].text.text, '```{\n  "file_path": "/a",\n  "content": "x"\n}```')
})

test('Slack control characters are escaped, and a code fence in the input cannot close the block', () => {
  const m = escalationMessage({ ...CALL, input: { command: 'a < b && echo ```x```' }, reason: 'see <@U1> & co' })
  assert.equal(m.blocks[1].text.text, 'see &lt;@U1&gt; &amp; co')
  assert.equal(m.blocks[2].text.text, "```a &lt; b &amp;&amp; echo '''x'''```")
})

test('each text stays inside the Slack limits: 150 for a header, 3000 for a section', () => {
  const m = escalationMessage({ ...CALL, tool: 'T'.repeat(400), input: { command: 'x'.repeat(9000) }, reason: 'r'.repeat(9000) })
  assert.ok(m.blocks[0].text.text.length <= 150)
  for (const b of m.blocks.filter((b) => b.type === 'section')) assert.ok(b.text.text.length <= 3000, `${b.text.text.length}`)
  assert.match(m.blocks[2].text.text, /```$/)
})

// Owner review of the Slack samples, 2026-12-12: the away root and the away report use Block Kit; an empty list shows N/A.
const SINCE = '2026-12-12T08:35:00.668Z'
const at = (iso) => `<!date^${Math.floor(Date.parse(iso) / 1000)}^{date_short_pretty} at {time}|${iso}>`

test('the away root keeps its text, and its blocks show the heading, the start time in the reader time zone, and the repository', () => {
  const m = periodRootMessage({ since: SINCE, repo: '/Users/me/shark-skills' })
  assert.equal(m.text, `Away mode since ${SINCE}: escalations`)
  assert.equal(m.blocks[0].text.text, ':crescent_moon: Away mode is on')
  const fields = m.blocks[1].fields.map((f) => f.text)
  assert.deepEqual(fields, ['*Repository*\nshark-skills', `*Since*\n${at(SINCE)}`])
  assert.match(m.blocks.at(-1).elements[0].text, /Reply \*yes\* to allow a call one time/)
})

test('the standby root keeps its text and says standby; a since that is not a date shows as it is', () => {
  const m = periodRootMessage({ since: 'T1', period: 'standby' })
  assert.equal(m.text, 'Standby since T1: messages')
  assert.equal(m.blocks[0].text.text, ':large_blue_circle: Standby is on')
  assert.deepEqual(m.blocks[1].fields.map((f) => f.text), ['*Since*\nT1'])
})

const REPORT = {
  since: SINCE,
  endedAt: '2026-12-12T10:49:00.000Z',
  counts: { allow: 3, deny: 1, reconsider: 0, escalate: 1, 'hard-deny': 1, queued: 2 },
  queued: [{ at: '2026-12-12T09:01:00.000Z', tool: 'Bash', input: 'git push origin next', reason: 'Away mode is on: push waits for the owner.' }],
  escalated: [],
  digest: '# Away mode: x\n',
}

test('the away report has a heading, the period with its length, and the six counts as fields', () => {
  const m = awayReportMessage(REPORT)
  assert.equal(m.blocks[0].text.text, ':sunrise: Away mode ended')
  assert.deepEqual(m.blocks[1].fields.map((f) => f.text), [`*Since*\n${at(SINCE)}`, `*Ended*\n${at(REPORT.endedAt)}`, '*Length*\n2 h 14 min'])
  assert.deepEqual(m.blocks[2].fields.map((f) => f.text), ['*Allowed*\n3', '*Denied*\n1', '*Reconsidered*\n0', '*Escalated*\n1', '*Hard denied*\n1', '*Queued*\n2'])
  assert.match(m.text, /Away mode ended/)
})

test('the away report lists each call with its time, tool, input and reason; an empty list shows N/A', () => {
  const m = awayReportMessage(REPORT)
  const sections = m.blocks.filter((b) => b.type === 'section' && b.text).map((b) => b.text.text)
  assert.ok(sections.includes(`*Queued calls*\n• ${at(REPORT.queued[0].at)}  \`Bash\`  \`git push origin next\`\n    push waits for the owner.`), sections.join('\n---\n'))
  assert.ok(sections.includes('*Escalated calls*\nN/A'))
  assert.match(m.blocks.at(-1).elements[0].text, /full report is attached/)
})

test('the away report escapes the call text and keeps a long list inside the section limit', () => {
  const many = Array.from({ length: 80 }, (_, i) => ({ at: SINCE, tool: 'Bash', input: `echo ${'x'.repeat(150)} <${i}>`, reason: 'Away mode is on: r & s' }))
  const m = awayReportMessage({ ...REPORT, queued: many })
  const queued = m.blocks.find((b) => b.text?.text.startsWith('*Queued calls*')).text.text
  assert.ok(queued.length <= 3000, `${queued.length}`)
  assert.match(queued, /&lt;0&gt;/)
  assert.match(queued, /r &amp; s/)
})
