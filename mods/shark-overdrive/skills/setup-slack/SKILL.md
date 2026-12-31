---
name: setup-slack
description: Guides a new user through the Slack channel of shark-overdrive, step by step, with a check after each step. Use when the user says "set up slack", "connect slack", "setup-slack" or "slack channel".
---

# Set up the Slack channel

Do the steps in order. After each step, run its check. If a check fails, fix that step before you go on.
Tell the user to run each command that handles a token in a separate terminal window, not in this chat.
The text of a `!` command and its output are added to the conversation, so a token in a `!` command would reach you.

Rules for you:

- Never ask the user to paste a token in the chat.
- Never print a token. Never read the Keychain value yourself.
- Say what each step does in one sentence, then give the command.

The files are in `${CLAUDE_PLUGIN_ROOT}/channel/`: `slack-app-manifest.yaml` and `slack-check.mjs`.

## Step 1. Create the app

1. Show the user the path of `${CLAUDE_PLUGIN_ROOT}/channel/slack-app-manifest.yaml`. Offer to show the file.
2. Tell the user: open https://api.slack.com/apps. Choose Create New App, then From a manifest.
3. Choose the workspace. Paste the manifest as YAML. Choose Create.

Check: the user sees an app named `shark` with Socket Mode on (Settings, Socket Mode). Ask the user to confirm.

## Step 2. Make the app-level token and install the app

1. Tell the user: open Basic Information, App-Level Tokens, Generate Token and Scopes.
2. Name it `shark`. Add the scope `connections:write`. Choose Generate. The token starts with `xapp-`.
   The user makes this token by hand. A manifest cannot make it.
3. Open Install App. Choose Install to Workspace. Allow the scopes.
   The bot token (Bot User OAuth Token) starts with `xoxb-`.

Check: Install App shows a Bot User OAuth Token. Ask the user to confirm. Do not ask for the value.

## Step 3. Store both tokens in the Keychain

Tell the user to open a separate terminal window and run these two commands, one at a time.
Each command asks for the token. The user types it at the prompt of `security`. The token does not enter the chat.

```text
security add-generic-password -U -s shark-slack -a bot -w
security add-generic-password -U -s shark-slack -a app -w
```

The `bot` account holds the `xoxb-` token. The `app` account holds the `xapp-` token.
If `security` shows no prompt, the user adds the token after `-w`, and then clears that line from the shell history.

Check: run this command. It prints only `stored` or `missing`, never a token.

```bash
for a in bot app; do security find-generic-password -s shark-slack -a $a >/dev/null 2>&1 && echo "$a stored" || echo "$a missing"; done
```

Expected: `bot stored` and `app stored`.

## Step 4. Check the bot token

```bash
node "${CLAUDE_PLUGIN_ROOT}/channel/slack-check.mjs" auth
```

Expected: `ok`.

| Output | Action |
| --- | --- |
| `no_token` | Do step 3 again. |
| `invalid_auth` or `token_revoked` | The `bot` item is wrong. Copy the Bot User OAuth Token again, and do step 3 for `bot`. |
| `network_error` | Check the network. Run the check again. |

## Step 5. Find the channel and check the bot is in it

Ask the user for the channel name, for example `shark-work`. Never ask for a token.

```bash
node "${CLAUDE_PLUGIN_ROOT}/channel/slack-check.mjs" channel <name>
```

Expected: `<ID> member`. Keep the channel ID (it starts with `C` or `G`).

| Output | Action |
| --- | --- |
| `<ID> not_member` | Tell the user: invite the bot. In the channel, type `/invite @shark`. Run the check again. |
| `channel_not_found` | The name is wrong, or the channel is private and the bot is not in it. Invite the bot, then run the check again. |
| `missing_scope` | The app was made from an older manifest. Add `channels:read` and `groups:read` in OAuth & Permissions and reinstall the app. Or use the fallback below. |

Fallback: ask the user for the channel ID. Open the channel, choose its name, then About. The ID is at the bottom.
Run `channel <ID>` instead. It checks membership with the scopes that the app already has.

## Step 6. Get the member ID of the owner

Tell the user: in Slack, open your own profile. Choose More (the three dots), then Copy member ID.
The ID starts with `U`. It is not a secret. The user can paste it in the chat.

Check: the ID matches `U` followed by capital letters and digits.

## Step 7. Write the settings

Tell the user to open `/shark-settings`, or to set `pluginConfigs.shark-overdrive.options` in the user `settings.json`.
The settings:

| Setting | Value |
| --- | --- |
| `slack` | `on` |
| `slackOwner` | Your own member ID from step 6. Set this first. Direct messages, away escalations and login alerts go to this person. An empty `slackOwner` turns the direct message features off. |
| `slackChannels` | `<channel ID>=<absolute path of the repository>`. Add `dm` to use the direct message with the bot. |
| `slackAllow` | The member IDs that the bot accepts. An empty list accepts nobody. The order means nothing. Add the ID from step 6, and the IDs of other people the bot accepts. |
| `slackApprovers` | The member IDs that can approve. At most 2. |
| `slackParallel` | Optional. The most approved requests that one session works on at once, each in its own worktree. Default 2. |
| `slackTriageSkills` | Optional. Skill names, comma-separated, that the read-only triage agent loads. Default: none. |

Check: ask the user to read back the five required values (IDs and paths only). Check that `slackOwner` is set (one ID) and that `slackAllow` is not empty.

## Step 8. Start Claude Code with the channel

The channel is a development channel. Tell the user to start Claude Code with this command:

```bash
claude --dangerously-load-development-channels plugin:shark-overdrive@shark-skills
```

Claude Code shows a dialog that says the channel is not from the approved list.
Choose the option that trusts the development channel for this session.
The flag is needed each time you start a session with the channel.

Check: the status line shows `slack`. If it shows `slack down`, do steps 3 and 4 again, then restart.
Ask the user to post a short message in the channel from an ID in `slackAllow`.
The message must arrive in the session as a channel notification.

## Step 9. Check away mode

Tell the user to run `/shark-presence` with no word, then `/shark-presence standby`.

Check: the first answer shows the presence state. The second answer says that the session is standby, and the board row shows `standby`. Team posts of the repository reach only a standby session. When away mode is on, a request that needs the owner goes to the
direct message of `slackOwner` in Slack.

## Done

Say in one sentence what works now. List each step that you could not check.
