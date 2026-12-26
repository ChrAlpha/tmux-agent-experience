# tmag-telegram

A lightweight, zero-dependency Telegram bridge for
[tmag](https://github.com/ChrAlpha/tmux-agent-experience) over
[`tmag/http/v2`](../../docs/http-api.md).

Run it in a tmux window beside `tmag serve` to receive private-chat alerts when
an agent needs permission or finishes a turn, approve or deny permissions with
inline buttons, send short follow-up prompts by replying to messages, and jump
into [`tmag-client`](../client/README.md) when you need full diffs, plans,
questions or terminal screens.

> **Privacy notice:** `tmag` itself never stores or forwards prompts, tool
> inputs or replies. `tmag-telegram` fetches tool inputs (`GET /v2/request`)
> and turn replies (`GET /v2/read?last=1`) with your owner token so it can show
> them in Telegram. Any command, path or reply displayed in Telegram leaves
> your machine for Telegram's servers. Use [`tmag-client`](../client/README.md)
> over Tailscale if you want content to stay on your own tailnet.

## Scope

- **One private chat only.** Requires your numeric `TELEGRAM_USER_ID` and
  accepts updates only from that private chat (`chat.type === "private"`,
  `chat.id === TELEGRAM_USER_ID`, `from.id === TELEGRAM_USER_ID`). Group chats
  and all other users are ignored silently.
- **Live reconciliation.** Subscribes to `/v2/watch` instead of relying on
  one-way notifications. When a request clears from `/v2/watch` (for example
  when approved in tmux or `tmag-client`, or when the session ends), the
  Telegram card updates automatically and removes its stale buttons. (Codex
  daemon approvals remain in `s.requests` while the approved tool runs, so
  externally answered Codex cards clear once the tool finishes; tapping a
  button meanwhile is safely refused by `tmag`.)
- **Intentionally lightweight.**
  - `permission` requests: **Allow**, **Deny**, and **Stop turn** buttons (plus
    an optional **Open in tmag-client** link).
  - `question` and `plan` requests: read-only summary with a direct link into
    `tmag-client` (when `TMAG_CLIENT_URL` is set) or a reminder to answer in
    tmux.
  - Finished turns (for you, not turns collected by another agent's
    `tmag send --wait`): short reply excerpt; swipe-reply to send a follow-up
    prompt.
  - Commands: `/list`, `/send <id> <prompt>`, `/stop <id>`, `/help`. Plain
    messages without reply-to never guess a target session.

## Setup

You need tmag 0.12.0 or later with `tmag serve` running (`prefix + M-r`), and
Node.js 22.18 or later.

1. Create a bot with [@BotFather](https://t.me/BotFather) and note its token.
   Send `/start` to your new bot once so Telegram allows it to message you, and
   find your numeric Telegram user ID (for example via `@userinfobot` or by
   reading `message.from.id` from `getUpdates`).

2. From the repository root, build the package in a subshell (keeping your
   shell at the repository root):

   ```sh
   (cd packages && pnpm install && pnpm --filter tmag-telegram build)
   ```

3. Open a tmux window in the repository root, issue a dedicated owner token
   directly into the environment, read the Telegram bot token without saving it
   to shell history, and start the bridge:

   ```sh
   export TMAG_TOKEN="$(tmag auth issue telegram)"
   export TELEGRAM_USER_ID="123456789"
   read -rs -p "TELEGRAM_BOT_TOKEN: " TELEGRAM_BOT_TOKEN; echo
   export TELEGRAM_BOT_TOKEN
   # Optional: attach "Open in tmag-client" buttons to cards
   export TMAG_CLIENT_URL="https://box.tail1234.ts.net"

   node packages/telegram/dist/src/cli.js
   ```

   Or load both secrets from your password manager (`op read`, `pass`, etc.)
   instead of prompting interactively. Closing the tmux window (or pressing
   `Ctrl-C`) stops the bridge cleanly. No background daemon is installed and no
   prompts or replies are written to disk.

### Environment variables

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | Yes | — | Bot token from `@BotFather` |
| `TELEGRAM_USER_ID` | Yes | — | Your positive numeric Telegram user ID (private chat only) |
| `TMAG_TOKEN` | Yes | — | Owner bearer token from `tmag auth issue telegram` |
| `TMAG_URL` | No | `http://127.0.0.1:7777` | Base URL of `tmag serve` |
| `TMAG_CLIENT_URL` | No | — | Base URL of `tmag-client` (also supports `https://host/#/computer` for secondary machines) |
| `TELEGRAM_API_BASE` | No | `https://api.telegram.org` | Telegram Bot API endpoint (for local Bot API servers or testing) |

## Security notes

- `TMAG_TOKEN` carries full owner authority on `tmag serve`. Keep both
  `TELEGRAM_BOT_TOKEN` and `TMAG_TOKEN` out of shell history and scripts under
  version control, and revoke the bridge's token with `tmag auth revoke <id>`
  if you stop using it.
- On startup, `tmag-telegram` drains updates queued while it was offline so old
  commands or button taps are never replayed. Inline button tokens live only in
  memory; tapping a button from before a restart expires safely without acting.

## Developing

In `packages/telegram`:

```sh
pnpm install
pnpm check    # Biome, TypeScript and unit tests
pnpm e2e      # real tmag serve, private tmux, fake agents and mock Telegram server
pnpm build    # dist/
```

`TMAG_TELEGRAM_CLI` runs the end-to-end tests against a built or installed
binary instead of `src/cli.ts`.
