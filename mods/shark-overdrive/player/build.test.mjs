// @ts-check
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { buildId, currentBuild } from './build.mjs'

describe('build id', () => {
  test('the build id covers only the player code', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-b-'))
    try {
      fs.writeFileSync(path.join(dir, 'a.mjs'), 'one')
      fs.writeFileSync(path.join(dir, 'a.test.mjs'), 'test')
      fs.mkdirSync(path.join(dir, 'testdata'))
      fs.writeFileSync(path.join(dir, 'testdata', 'fake.mjs'), 'fake')
      const first = buildId(dir)
      assert.match(first, /^[0-9a-f]{12}$/)
      fs.writeFileSync(path.join(dir, 'a.test.mjs'), 'test changed')
      fs.writeFileSync(path.join(dir, 'testdata', 'fake.mjs'), 'fake changed')
      fs.writeFileSync(path.join(dir, 'notes.txt'), 'text')
      assert.equal(buildId(dir), first)
      fs.writeFileSync(path.join(dir, 'a.mjs'), 'two')
      assert.notEqual(buildId(dir), first)
      const second = buildId(dir)
      fs.writeFileSync(path.join(dir, 'b.mjs'), 'two')
      assert.notEqual(buildId(dir), second)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('the test env replaces the build id', () => {
    assert.equal(currentBuild({ SHARK_MUSIC_BUILD: 'old' }), 'old')
    assert.match(currentBuild({}), /^[0-9a-f]{12}$/)
  })
})
