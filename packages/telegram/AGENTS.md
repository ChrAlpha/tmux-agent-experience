# AGENTS.md

Guidance for coding agents working in this package. README.md introduces the
product; this file says how to change it without breaking its promises.

## What this is

A foreground Telegram bridge over [tmag](https://github.com/ChrAlpha/tmux-agent-experience)'s
local HTTP API (`tmag/http/v2`). Run in a tmux window beside `tmag serve`, it
forwards agent permission prompts, questions, plans and finished-turn summaries
to one private Telegram chat, lets the owner approve or deny permissions and
send short follow-up prompts, and automatically removes stale inline buttons
when requests are decided outside Telegram.

## Promises

- **It speaks one contract.** Only `tmag/http/v2`, as `docs/http-api.md`
  documents it, and the `tmag/v2` documents it relays; `src/contract.ts` types
  what it reads and writes. It imports nothing of tmag's Go code or
  `packages/client`.
- **Zero runtime dependencies.** This process holds both a tmag owner bearer
  token and a Telegram bot token. SSE parsing (`src/sse.ts`) and Telegram Bot
  API calls (`src/telegram.ts`) use Node's built-in `fetch` and Web Streams
  with no runtime dependencies.
- **Private single-user allowlist only.** Every Telegram message and callback
  query must satisfy `chat.type === 'private'`, `chat.id === TELEGRAM_USER_ID`,
  and `from.id === TELEGRAM_USER_ID` (and non-bot for messages). Group chats
  and all other users are ignored silently.
- **No secrets in argv or logs.** `TELEGRAM_BOT_TOKEN` and `TMAG_TOKEN` come
  only from environment variables, never CLI flags, and Telegram errors never
  include request URLs or tokens.
- **No daemon, no disk content.** Runs in the foreground until `SIGINT` or
  `SIGTERM`. Active card mappings, callback tokens and message routes live in
  bounded in-memory maps (`MAX_TOKENS`, `MAX_ROUTES`) and are never persisted
  to disk.
- **Live reconciliation, no blind retries.** Subscribes to `/v2/watch` as the
  single source of truth for open requests so a request removed from
  `s.requests` (decided in tmux or `tmag-client`, or on session exit) updates
  its Telegram card and strips inline controls automatically. For Codex daemon
  approvals answered outside Telegram, `tmag` retains the request in
  `s.requests` while the tool executes, so card cleanup is best-effort until
  `s.requests` clears (any tap meanwhile is safely refused by `tmag`). Control
  actions (`POST /v2/act`) are never retried automatically on timeout, gateway
  or network failure.
- **Explicit scope boundary.** Inline Allow/Deny buttons are shown only for
  answerable `permission` requests. Complex `question` and `plan` requests show
  a read-only summary and an optional `TMAG_CLIENT_URL` deep link to
  `tmag-client` rather than a partial chat form or blind plan approval. Plain
  messages without reply-to never guess a target session.

## Layout

| Path | Role |
| --- | --- |
| `src/cli.ts` | Entry point: startup checks, privacy notice, graceful shutdown |
| `src/config.ts` | Environment variable parsing and validation |
| `src/contract.ts` | Minimum tmag version (`minimum`) and `tmag/http/v2` types |
| `src/sse.ts` | Zero-dependency Server-Sent Events parser |
| `src/view.ts` | View reconstruction from `/v2/watch` and session helpers |
| `src/tmag.ts` | `tmag/http/v2` HTTP and SSE client |
| `src/telegram.ts` | Token-safe Telegram Bot API client over `fetch` |
| `src/format.ts` | Escaped Telegram HTML formatters, 4096-char bounding and `tmag-client` links |
| `src/bridge.ts` | Watch/poll loops, card lifecycle, allowlist gate, commands and callbacks |
| `test/unit/` | Unit tests with in-memory fakes (no tmux or network) |
| `test/e2e/` | End-to-end tests against real `tmag serve`, private tmux, fake agents and a local mock Telegram server |

## Commands

```sh
pnpm install
pnpm check    # Biome, TypeScript and unit tests
pnpm e2e      # needs Go and tmux
pnpm build    # dist/, what the package ships
```

## Conventions

- Node.js 22.18 or later runs sources directly: TypeScript with erasable syntax
  only and `.ts` relative imports, rewritten by `pnpm build`.
- Biome formats and lints; `pnpm format` applies it.
- Commits follow Conventional Commits. Code comments and docs are in English.
- `minimum` in `src/contract.ts` is the tmag release `tmag-telegram` requires,
  and `README.md` names it (checked by unit tests).
