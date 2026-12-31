import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { buildId } from '../player/build.mjs'
import { codeWatch, isNewer } from './code-watch.mjs'

const CODE_WATCH = fileURLToPath(new URL('./code-watch.mjs', import.meta.url))

// Task T-20261212-4821: the daemon kept the old code after a reload.
test('code that stays the same is never due', () => {
  const code = codeWatch(() => 'a', '0.7.0')
  assert.deepEqual([code.due(), code.due(), code.due()], [null, null, null])
})

test('changed files are due only when two checks in a row read the same new build', () => {
  let build = 'a'
  const code = codeWatch(() => build, '0.7.0')
  build = 'half-saved'
  assert.equal(code.due(), null)
  build = 'b'
  assert.equal(code.due(), null)
  assert.equal(code.due(), 'files')
})

test('files that go back to the started build are not due', () => {
  let build = 'a'
  const code = codeWatch(() => build, '0.7.0')
  build = 'b'
  code.due()
  build = 'a'
  assert.deepEqual([code.due(), code.due()], [null, null])
})

test('a folder that cannot be read is not due: a restart from it fails', () => {
  let isGone = false
  const code = codeWatch(() => { if (isGone) throw new Error('ENOENT'); return 'a' }, '0.7.0')
  isGone = true
  assert.deepEqual([code.due(), code.due()], [null, null])
})

test('only a client of a higher version makes the daemon due, and greet gives the version of the daemon', () => {
  const code = codeWatch(() => 'a', '0.7.0')
  for (const version of [undefined, '0.7.0', '0.6.9', 'unknown']) assert.equal(code.greet(version), '0.7.0')
  assert.equal(code.due(), null)
  code.greet('0.10.0')
  assert.equal(code.due(), 'client')
})

test('work in progress holds the daemon until it settles, also when it fails', async () => {
  const code = codeWatch(() => 'a', '0.7.0')
  code.greet('0.8.0')
  let fail = () => {}
  const work = code.track(new Promise((_, reject) => { fail = () => reject(new Error('x')) }))
  assert.equal(code.due(), null)
  fail()
  await assert.rejects(work)
  assert.equal(code.due(), 'client')
})

test('isNewer compares the numbers, not the text', () => {
  assert.equal(isNewer('0.10.0', '0.9.9'), true)
  assert.equal(isNewer('1.0.0', '0.9.9'), true)
  assert.equal(isNewer('0.9.9', '0.10.0'), false)
  assert.equal(isNewer('0.7.0', '0.7.0'), false)
  assert.equal(isNewer('bad', '0.7.0'), false)
})

// D-20261215-c8f0: the mod compares the channel build of the session start with the build of its own folder.
test('the build command prints the build of the channel folder', () => {
  const printed = execFileSync(process.execPath, [CODE_WATCH, 'build'], { encoding: 'utf8' })
  assert.match(printed, /^[0-9a-f]{12}\n$/)
  assert.equal(printed.trim(), buildId(dirname(CODE_WATCH)))
})
