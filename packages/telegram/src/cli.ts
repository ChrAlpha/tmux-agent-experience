#!/usr/bin/env node
// tmag-telegram: foreground Telegram bridge over tmag/http/v2.

import { readFileSync } from 'node:fs'
import { Bridge } from './bridge.ts'
import { ConfigError, loadConfig } from './config.ts'
import { minimum, older } from './contract.ts'
import { HttpTelegramClient } from './telegram.ts'
import { Failure, HttpTmagClient } from './tmag.ts'

// Support both direct TS execution (src/cli.ts -> ../package.json) and built JS (dist/src/cli.js -> ../../package.json).
function readVersion(): string {
  for (const rel of ['../package.json', '../../package.json']) {
    try {
      const parsed = JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8')) as {
        name?: string
        version?: string
      }
      if (parsed.name === 'tmag-telegram' && parsed.version) return parsed.version
    } catch {
      // try next path
    }
  }
  return '0.0.0'
}

const help = `tmag-telegram — private-chat Telegram bridge over tmag/http/v2

Usage:
  tmag-telegram            run the bridge in the foreground (e.g. a tmux window)
  tmag-telegram version    print version
  tmag-telegram --help     show this help

Environment variables:
  TELEGRAM_BOT_TOKEN  (required) Bot token from @BotFather
  TELEGRAM_USER_ID    (required) Your numeric Telegram user ID (private chat only)
  TMAG_TOKEN          (required) Owner bearer token from \`tmag auth issue telegram\`
  TMAG_URL            (optional) tmag serve base URL (default: http://127.0.0.1:7777)
  TMAG_CLIENT_URL     (optional) tmag-client URL for deep links (e.g. https://box.ts.net)
  TELEGRAM_API_BASE   (optional) Telegram Bot API base URL (default: https://api.telegram.org)

Privacy:
  Tool inputs and agent replies shown in Telegram leave this machine for Telegram's servers.
`

function fail(message: string, next: string, code: number): never {
  console.error(`tmag-telegram: ${message}`)
  console.error(`next: ${next}`)
  process.exit(code)
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h' || args[0] === 'help')) {
    console.log(help.trimEnd())
    return
  }
  if (args.length === 1 && (args[0] === 'version' || args[0] === '--version' || args[0] === '-v')) {
    console.log(readVersion())
    return
  }
  if (args.length > 0) {
    // Never echo rejected arguments: a user may have passed a token as a flag or positional arg.
    fail(
      'tmag-telegram takes no extra arguments; pass tokens through environment variables',
      'run `tmag-telegram --help` to see the environment variables',
      2,
    )
  }

  let cfg: ReturnType<typeof loadConfig>
  try {
    cfg = loadConfig(process.env)
  } catch (err) {
    if (err instanceof ConfigError) fail(err.message, err.next, 2)
    throw err
  }

  const ctl = new AbortController()
  const stop = () => ctl.abort()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)

  const tmag = new HttpTmagClient(cfg.tmagUrl, cfg.tmagToken)
  const telegram = new HttpTelegramClient(cfg.telegramBotToken, cfg.telegramApiBase)

  let info: Awaited<ReturnType<HttpTmagClient['info']>>
  try {
    info = await tmag.info(ctl.signal)
  } catch (err) {
    if (ctl.signal.aborted) return
    if (err instanceof Failure && err.status === 401) {
      fail(err.message, 'issue a valid token with `tmag auth issue telegram` and set TMAG_TOKEN', 1)
    }
    fail(
      `could not reach tmag serve at ${cfg.tmagUrl}: ${(err as Error).message}`,
      'start `tmag serve` (prefix + M-r) or check TMAG_URL',
      1,
    )
  }

  if (older(info.version, minimum)) {
    fail(
      `tmag ${info.version} is older than ${minimum}, which tmag-telegram requires`,
      `update tmag to ${minimum} or later`,
      1,
    )
  }

  let me: Awaited<ReturnType<HttpTelegramClient['getMe']>>
  try {
    me = await telegram.getMe(ctl.signal)
  } catch (err) {
    if (ctl.signal.aborted) return
    fail((err as Error).message, 'check TELEGRAM_BOT_TOKEN and network connectivity to Telegram', 1)
  }

  const botName = me.username ? `@${me.username}` : `bot#${me.id}`
  console.error(
    `tmag-telegram: connected to ${cfg.tmagUrl} (tmag ${info.version}, instance ${info.instance}) as ${botName} for Telegram user ${cfg.telegramUserId}`,
  )
  console.error(
    'tmag-telegram: note: tool inputs and agent replies shown in Telegram leave this machine for Telegram servers.',
  )

  const bridge = new Bridge({
    userId: cfg.telegramUserId,
    clientUrl: cfg.tmagClientUrl,
    tmag,
    telegram,
  })

  try {
    await bridge.run(ctl.signal)
  } catch (err) {
    if (ctl.signal.aborted) return
    fail((err as Error).message, 'check TMAG_TOKEN and TELEGRAM_BOT_TOKEN, then restart tmag-telegram', 1)
  }
}

main().catch((err) => {
  console.error(`tmag-telegram: ${(err as Error).message}`)
  process.exit(1)
})
