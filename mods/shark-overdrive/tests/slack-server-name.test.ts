import { expect, test } from 'claude-code/testing'

import { callSlack } from '../src/kit/slack'

// Live check 2026-12-12 (first end-to-end Slack test): `$.mcp.call` names a plugin server as /mcp lists it,
// `plugin:shark-overdrive:shark-slack`. The bare `shark-slack` found no server, so the status line showed `slack down`.
test('the mod calls the channel server by the name that /mcp lists', async () => {
  const servers: string[] = []
  const $ = {
    mcp: {
      call: async (server: string) => {
        servers.push(server)
        return { isError: false, content: [{ type: 'text', text: '{"request":null}' }] }
      },
    },
    ui: { log: () => {} },
  }
  const answer = await callSlack($ as never, 'request', { id: 'status' })
  expect(answer).toEqual({ ok: true, value: { request: null } })
  expect(servers).toEqual(['plugin:shark-overdrive:shark-slack'])
})
