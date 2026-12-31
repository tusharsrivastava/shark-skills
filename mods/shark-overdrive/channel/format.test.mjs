import assert from 'node:assert/strict'
import { test } from 'node:test'

import { attachmentName, awayReportMessage, escalationMessage, escalationReplyMessage, periodRootMessage, requestMessage } from './format.mjs'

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

test('the away root keeps its text, and its blocks show the heading, then the repository and the start time in the reader time zone on one line', () => {
  const m = periodRootMessage({ since: SINCE, repo: '/Users/me/shark-skills' })
  assert.equal(m.text, `Away mode since ${SINCE}: escalations`)
  assert.equal(m.blocks[0].text.text, ':crescent_moon: Away mode is on')
  assert.equal(m.blocks[1].text.text, `*shark-skills*  ·  since ${at(SINCE)}`)
  assert.match(m.blocks.at(-1).elements[0].text, /Reply \*yes\* to allow a call one time/)
})

test('the standby root keeps its text and says standby; a since that is not a date shows as it is', () => {
  const m = periodRootMessage({ since: 'T1', period: 'standby' })
  assert.equal(m.text, 'Standby since T1: messages')
  assert.equal(m.blocks[0].text.text, ':large_blue_circle: Standby is on')
  assert.equal(m.blocks[1].text.text, 'since T1')
})

const REPORT = {
  since: SINCE,
  endedAt: '2026-12-12T10:49:00.000Z',
  counts: { allow: 3, deny: 1, reconsider: 0, escalate: 1, 'hard-deny': 1, queued: 2 },
  queued: [{ at: '2026-12-12T09:01:00.000Z', tool: 'Bash', input: 'git push origin next', reason: 'Away mode is on: push waits for the owner.' }],
  escalated: [],
  digest: '# Away mode: x\n',
}

// Owner review of the live report, 2026-12-12: the fields stacked into 18 lines in the narrow thread pane.
test('the away report has a heading, the period with its length on one line, and the six counts on one line', () => {
  const m = awayReportMessage(REPORT)
  assert.equal(m.blocks[0].text.text, ':sunrise: Away mode ended')
  assert.equal(m.blocks[1].text.text, `${at(SINCE)} → ${at(REPORT.endedAt)}  ·  2 h 14 min`)
  assert.equal(m.blocks[2].text.text, ':white_check_mark: 3 allowed  ·  :no_entry: 1 denied  ·  :repeat: 0 reconsidered  ·  :mega: 1 escalated  ·  :no_entry_sign: 1 hard denied  ·  :hourglass: 2 queued')
  assert.ok(m.blocks.every((b) => !b.fields), 'no field block')
  assert.match(m.text, /Away mode ended/)
})

test('the away report lists each call with its time, tool, input and reason; an empty list is one N/A line', () => {
  const m = awayReportMessage(REPORT)
  const sections = m.blocks.filter((b) => b.type === 'section' && b.text).map((b) => b.text.text)
  assert.ok(sections.includes(`*Queued calls*\n• ${at(REPORT.queued[0].at)}  \`Bash\`  \`git push origin next\`\n    push waits for the owner.`), sections.join('\n---\n'))
  assert.ok(sections.includes('*Escalated calls:* N/A'))
})

test('the away report escapes the call text and keeps a long list inside the section limit', () => {
  const many = Array.from({ length: 80 }, (_, i) => ({ at: SINCE, tool: 'Bash', input: `echo ${'x'.repeat(150)} <${i}>`, reason: 'Away mode is on: r & s' }))
  const m = awayReportMessage({ ...REPORT, queued: many })
  const queued = m.blocks.find((b) => b.text?.text.startsWith('*Queued calls*')).text.text
  assert.ok(queued.length <= 3000, `${queued.length}`)
  assert.match(queued, /&lt;0&gt;/)
  assert.match(queued, /r &amp; s/)
})

// Task T-20261212-1332: the request messages from the samples that the owner approved on 2026-12-12.
const mrkdwnOf = (m) => m.blocks.map((b) => b.text?.text ?? b.elements[0].text)

test('a triage shows the kind, the estimate and the reason, then how to approve it', () => {
  const m = requestMessage.triaged({ request: 'R-1', kind: 'bug', estimate: '1-4h', reason: 'a < b', approvers: ['U1', 'U2'] })
  assert.equal(m.text, 'bug, estimate 1-4h. a < b\nReply "approved" (approvers: <@U1>, <@U2>).')
  assert.deepEqual(mrkdwnOf(m), [':inbox_tray: *New request triaged*  ·  bug, estimate *1-4h*\na &lt; b', 'Reply *approved* to start  ·  approvers: <@U1>, <@U2>  ·  R-1'])
})

test('each other request message keeps its text and has its approved look', () => {
  const cases = [
    [requestMessage.approved({ user: 'U1' }), 'Approved by <@U1>. Working.', [':white_check_mark: *Approved* by <@U1>. Working on it.']],
    [requestMessage.notApprover({ approvers: ['U1', 'U2'] }), 'Only an approver can approve.', [':lock: *Only an approver can approve.* Ask <@U1>, <@U2>.']],
    [requestMessage.notApprover({ approvers: [] }), 'Only an approver can approve.', [':lock: *Only an approver can approve.*']],
    [requestMessage.denied({ denial: 'new feature request', reason: 'too <big>' }), 'Denied: new feature request. too <big>', [':no_entry: *Denied:* new feature request.\ntoo &lt;big&gt;']],
    [requestMessage.expired(), 'Expired: no approval in 24 h.', [':hourglass: *Expired:* no approval in 24 h. Post again to restart.']],
    [requestMessage.restarted(), 'Session restarted; approve again to continue.', [':arrows_counterclockwise: *Session restarted.* Reply *approved* again to continue.']],
    [requestMessage.noWorker(), 'No active worker is available to pick it up right away; it will be picked up soon.', [':zzz: *No worker is free now.* Your reply is kept, and a session picks it up when it starts.']],
    [requestMessage.done({ request: 'R-1', summary: 'fixed a & b' }), 'Done: fixed a & b', [':tada: *Done:* fixed a &amp; b', 'R-1']],
  ]
  for (const [m, text, blocks] of cases) {
    assert.equal(m.text, text)
    assert.deepEqual(mrkdwnOf(m), blocks)
  }
})

const CALL_REPLY = { kind: 'call', tool: 'Bash', user: 'U1', escalation: 'E-1' }

test('a reply to a call is confirmed as allowed, not allowed, or still waiting', () => {
  assert.equal(mrkdwnOf(escalationReplyMessage({ ...CALL_REPLY, isGranted: true, words: 'yes' }))[0], ':white_check_mark: *Allowed one time:* `Bash` by <@U1>')
  for (const words of ['no', 'No, I push myself', 'nope', 'denied.', "don't", 'do not push'])
    assert.equal(mrkdwnOf(escalationReplyMessage({ ...CALL_REPLY, words }))[0], ':no_entry: *Not allowed:* `Bash`. Your words go to the agent.', words)
  for (const words of ['why do you need this?', 'not sure, show the diff', 'now is bad', 'yes but only on next'])
    assert.equal(mrkdwnOf(escalationReplyMessage({ ...CALL_REPLY, words }))[0], ':speech_balloon: *Received.* Your words go to the agent. The call still waits for *yes*.', words)
  assert.equal(mrkdwnOf(escalationReplyMessage({ ...CALL_REPLY, words: 'no' })).at(-1), 'E-1')
})

test('a reply to a question is confirmed with the words of the owner, escaped and cut', () => {
  const m = escalationReplyMessage({ ...CALL_REPLY, kind: 'question', words: 'no, take "yes" &amp; &lt;b&gt; <@U9>' })
  const shown = 'no, take "yes" &amp; &lt;b&gt; &lt;@U9&gt;'
  assert.equal(mrkdwnOf(m)[0], `:speech_balloon: *Answer received:* ${shown}`, 'Slack sends < as &lt;, and a mention must not ping again')
  assert.equal(m.text, `Answer received: ${shown}`)
  const long = mrkdwnOf(escalationReplyMessage({ ...CALL_REPLY, kind: 'question', words: 'x'.repeat(5000) }))[0]
  assert.ok(long.length < 400, `${long.length}`)
})

test('a triage with no estimate and no reason, which its tool allows, still gives a message', () => {
  const asked = requestMessage.triaged({ request: 'R-1', kind: 'bug', approvers: ['U1'] })
  assert.equal(mrkdwnOf(asked)[0], ':inbox_tray: *New request triaged*  ·  bug, estimate *?*')
  assert.deepEqual(mrkdwnOf(requestMessage.denied({ denial: 'not safe' })), [':no_entry: *Denied:* not safe.'])
})

// Decision D-20261212-14dd: the file card showed answer-1797064196.763879-1797064469111.md.
test('an attached file is named after its request and the local time, else after the local date and time', () => {
  const at = new Date(2026, 11, 2, 9, 5, 59).getTime()
  assert.equal(attachmentName({ request: 'R-mxjeyi9y', at }), 'answer-R-mxjeyi9y-0905.md')
  assert.equal(attachmentName({ at }), 'answer-2026-12-02-0905.md')
  assert.equal(attachmentName({ label: 'away-report', at }), 'away-report-2026-12-02-0905.md')
})
