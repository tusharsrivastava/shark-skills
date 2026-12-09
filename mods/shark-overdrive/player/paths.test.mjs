// @ts-check
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { musicDir, socketPath } from './paths.mjs'

const dataDir = '/data/plugin'

test('socket path is short and stable', () => {
  const tmpdir = '/' + 'a'.repeat(59)
  const first = socketPath({ dataDir, uid: 501, tmpdir, platform: 'darwin' })
  assert.ok(Buffer.byteLength(first) <= 100)
  assert.ok(first.endsWith('.sock'))
  assert.ok(first.startsWith(tmpdir + '/sm-'))
  assert.equal(first, socketPath({ dataDir, uid: 501, tmpdir, platform: 'darwin' }))
  assert.notEqual(first, socketPath({ dataDir, uid: 502, tmpdir, platform: 'darwin' }))
  assert.notEqual(first, socketPath({ dataDir: '/other', uid: 501, tmpdir, platform: 'darwin' }))
})

test('long tmpdir falls back to slash tmp', () => {
  const tmpdir = '/' + 'b'.repeat(94)
  assert.match(socketPath({ dataDir, uid: 501, tmpdir, platform: 'linux' }), /^\/tmp\/sm-[0-9a-f]{12}\.sock$/)
})

test('windows gives a named pipe', () => {
  assert.match(socketPath({ dataDir, uid: 'ann', tmpdir: 'C:\\t', platform: 'win32' }), /^\\\\\.\\pipe\\sm-[0-9a-f]{12}$/)
})

test('music dir is under the data dir', () => {
  assert.equal(musicDir(dataDir), '/data/plugin/music')
})
