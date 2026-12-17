import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, describe, test } from "node:test";
import { run } from "./slack-check.mjs";

const TOKEN = "xoxb-test-token-never-printed";
const CHANNELS = [
  { id: "C111", name: "general", is_member: true },
  { id: "C222", name: "ship", is_member: false },
];

let server;
let baseUrl;
let calls;

const reply = (res, body) => {
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
};

before(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    calls.push({ method: url.pathname.slice(1), auth: req.headers.authorization, query: url.searchParams });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return reply(res, { ok: false, error: "invalid_auth" });
    if (url.pathname === "/auth.test") return reply(res, { ok: true, user_id: "UBOT", team: "secret-team" });
    if (url.pathname === "/conversations.list") {
      const second = url.searchParams.get("cursor") === "page2";
      return reply(res, {
        ok: true,
        channels: second ? [CHANNELS[1]] : [CHANNELS[0]],
        response_metadata: { next_cursor: second ? "" : "page2" },
      });
    }
    if (url.pathname === "/conversations.history") {
      const id = url.searchParams.get("channel");
      if (id === "C111") return reply(res, { ok: true, messages: [] });
      if (id === "C222") return reply(res, { ok: false, error: "not_in_channel" });
      return reply(res, { ok: false, error: "channel_not_found" });
    }
    return reply(res, { ok: false, error: "unknown_method" });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const withToken = (token = TOKEN) => ({ readToken: () => token, baseUrl });

describe("slack-check auth", () => {
  test("prints ok when auth.test accepts the bot token", async () => {
    calls = [];
    assert.deepEqual(await run(["auth"], withToken()), { code: 0, line: "ok" });
    assert.equal(calls[0].auth, `Bearer ${TOKEN}`);
  });

  test("prints only the Slack error name when the token is wrong", async () => {
    assert.deepEqual(await run(["auth"], withToken("xoxb-other")), { code: 1, line: "invalid_auth" });
  });

  test("prints no_token when the Keychain has no item", async () => {
    const readToken = () => {
      throw new Error("could not be found");
    };
    assert.deepEqual(await run(["auth"], { readToken, baseUrl }), { code: 1, line: "no_token" });
  });

  test("prints network_error when Slack is unreachable", async () => {
    const result = await run(["auth"], { readToken: () => TOKEN, baseUrl: "http://127.0.0.1:1" });
    assert.deepEqual(result, { code: 1, line: "network_error" });
  });

  test("never prints the token or other fields of the answer", async () => {
    const { line } = await run(["auth"], withToken());
    assert.doesNotMatch(line, /xoxb|secret-team|UBOT/);
  });
});

describe("slack-check channel", () => {
  test("prints the ID and member for a channel that the bot joined, over two pages", async () => {
    assert.deepEqual(await run(["channel", "general"], withToken()), { code: 0, line: "C111 member" });
  });

  test("prints the ID and not_member for a channel that the bot did not join", async () => {
    assert.deepEqual(await run(["channel", "#ship"], withToken()), { code: 0, line: "C222 not_member" });
  });

  test("prints channel_not_found for an unknown name", async () => {
    assert.deepEqual(await run(["channel", "nope"], withToken()), { code: 1, line: "channel_not_found" });
  });

  test("checks membership of a channel ID without conversations.list", async () => {
    calls = [];
    assert.deepEqual(await run(["channel", "C111"], withToken()), { code: 0, line: "C111 member" });
    assert.deepEqual(await run(["channel", "C222"], withToken()), { code: 0, line: "C222 not_member" });
    assert.deepEqual(await run(["channel", "C999"], withToken()), { code: 1, line: "channel_not_found" });
    assert.ok(calls.every((c) => c.method === "conversations.history"));
  });

  test("prints the Slack error name when the token is wrong", async () => {
    assert.deepEqual(await run(["channel", "general"], withToken("xoxb-other")), { code: 1, line: "invalid_auth" });
  });
});

describe("slack-check usage", () => {
  test("prints usage for an unknown command or a missing channel name", async () => {
    assert.deepEqual(await run([], withToken()), { code: 2, line: "usage: slack-check.mjs auth | channel <name or ID>" });
    assert.equal((await run(["channel"], withToken())).code, 2);
  });
});
