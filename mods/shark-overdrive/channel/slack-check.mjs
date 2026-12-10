#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const USAGE = "usage: slack-check.mjs auth | channel <name or ID>";
const CHANNEL_ID = /^[CG][A-Z0-9]{2,}$/;
const MAX_PAGES = 20;

class SlackError extends Error {}

/**
 * Reads the bot token from the macOS Keychain (service `shark-slack`, account `bot`).
 *
 * @returns The token text.
 * @throws The Keychain has no such item.
 */
export function keychainBotToken() {
  const args = ["find-generic-password", "-s", "shark-slack", "-a", "bot", "-w"];
  return execFileSync("security", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

async function slack(baseUrl, token, method, params = {}) {
  const url = new URL(`${baseUrl}/${method}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  let answer;
  try {
    answer = await (await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}` } })).json();
  } catch {
    throw new SlackError("network_error");
  }
  if (!answer.ok) throw new SlackError(String(answer.error ?? "unknown_error"));
  return answer;
}

async function findChannelId(baseUrl, token, name) {
  let cursor = "";
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = { types: "public_channel,private_channel", exclude_archived: "true", limit: "200", cursor };
    const answer = await slack(baseUrl, token, "conversations.list", params);
    const found = answer.channels.find((channel) => channel.name === name);
    if (found) return { id: found.id, member: found.is_member };
    cursor = answer.response_metadata?.next_cursor ?? "";
    if (!cursor) break;
  }
  throw new SlackError("channel_not_found");
}

async function probeMembership(baseUrl, token, id) {
  try {
    await slack(baseUrl, token, "conversations.history", { channel: id, limit: "1" });
    return { id, member: true };
  } catch (error) {
    if (error.message === "not_in_channel") return { id, member: false };
    throw error;
  }
}

async function checkChannel(baseUrl, token, target) {
  const name = target.replace(/^#/, "");
  const { id, member } = CHANNEL_ID.test(name) ? await probeMembership(baseUrl, token, name) : await findChannelId(baseUrl, token, name);
  return `${id} ${member ? "member" : "not_member"}`;
}

async function runCommand(baseUrl, token, command, target) {
  if (command === "auth") {
    await slack(baseUrl, token, "auth.test");
    return { code: 0, line: "ok" };
  }
  return { code: 0, line: await checkChannel(baseUrl, token, target) };
}

/**
 * Runs one check against Slack and returns the one line to print.
 *
 * @param argv - The command words: `["auth"]` or `["channel", "<name or ID>"]`.
 * @param deps - Test seams. `readToken` returns the bot token. `baseUrl` is the Slack API root.
 * @returns The exit code and the line. The line is `ok`, `<ID> member`, `<ID> not_member` or a Slack error name.
 *
 * @example
 * await run(["channel", "ship"]); // { code: 0, line: "C024BE91L member" }
 */
export async function run(argv, { readToken = keychainBotToken, baseUrl = "https://slack.com/api" } = {}) {
  const [command, target] = argv;
  if (command !== "auth" && !(command === "channel" && target)) return { code: 2, line: USAGE };
  let token;
  try {
    token = readToken();
  } catch {
    return { code: 1, line: "no_token" };
  }
  try {
    return await runCommand(baseUrl, token, command, target);
  } catch (error) {
    if (error instanceof SlackError) return { code: 1, line: error.message };
    throw error;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { code, line } = await run(process.argv.slice(2));
  console.log(line);
  process.exitCode = code;
}
