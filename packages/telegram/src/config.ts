// Configuration parsed strictly from environment variables (never CLI flags,
// so tokens never appear in process arguments).

export interface Config {
  telegramBotToken: string
  telegramUserId: number
  telegramApiBase: string
  tmagUrl: string
  tmagToken: string
  tmagClientUrl: string | undefined
}

export class ConfigError extends Error {
  readonly next: string
  constructor(message: string, next: string) {
    super(message)
    this.next = next
  }
}

function parseHttpUrl(name: string, raw: string): string {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new ConfigError(`${name} is not a valid URL: ${raw}`, `set ${name} to an http:// or https:// URL`)
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new ConfigError(`${name} must use http:// or https://`, `set ${name} to an http:// or https:// URL`)
  }
  return raw.replace(/\/+$/, '')
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const telegramBotToken = env.TELEGRAM_BOT_TOKEN?.trim() ?? ''
  if (!telegramBotToken) {
    throw new ConfigError(
      'TELEGRAM_BOT_TOKEN is required',
      'create a bot with @BotFather and export TELEGRAM_BOT_TOKEN=...',
    )
  }

  const rawUserId = env.TELEGRAM_USER_ID?.trim() ?? ''
  if (!/^[1-9]\d*$/.test(rawUserId)) {
    throw new ConfigError(
      'TELEGRAM_USER_ID must be a positive numeric Telegram user ID',
      'set TELEGRAM_USER_ID to your numeric Telegram user ID (private chats only; group IDs are rejected)',
    )
  }
  const telegramUserId = Number(rawUserId)
  if (!Number.isSafeInteger(telegramUserId) || telegramUserId <= 0) {
    throw new ConfigError('TELEGRAM_USER_ID is out of range', 'set TELEGRAM_USER_ID to your numeric Telegram user ID')
  }

  const tmagToken = env.TMAG_TOKEN?.trim() ?? ''
  if (!tmagToken) {
    throw new ConfigError(
      'TMAG_TOKEN is required',
      'issue a credential with `tmag auth issue telegram` and export TMAG_TOKEN=...',
    )
  }

  const tmagUrl = parseHttpUrl('TMAG_URL', env.TMAG_URL?.trim() || 'http://127.0.0.1:7777')
  const telegramApiBase = parseHttpUrl('TELEGRAM_API_BASE', env.TELEGRAM_API_BASE?.trim() || 'https://api.telegram.org')
  const rawClientUrl = env.TMAG_CLIENT_URL?.trim()
  const tmagClientUrl = rawClientUrl ? parseHttpUrl('TMAG_CLIENT_URL', rawClientUrl) : undefined

  return {
    telegramBotToken,
    telegramUserId,
    telegramApiBase,
    tmagUrl,
    tmagToken,
    tmagClientUrl,
  }
}
