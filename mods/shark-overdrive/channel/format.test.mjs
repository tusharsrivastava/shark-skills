import assert from 'node:assert/strict'
import { test } from 'node:test'

import { escalationMessage } from './format.mjs'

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
