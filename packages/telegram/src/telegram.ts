// Minimal zero-dependency Telegram Bot API client over built-in fetch.
// Never includes the bot token or request URL in thrown errors or logs.

export interface TelegramUser {
  id: number
  is_bot?: boolean
  username?: string
}

export interface TelegramChat {
  id: number
  type: 'private' | 'group' | 'supergroup' | 'channel' | string
}

export interface TelegramMessage {
  message_id: number
  chat: TelegramChat
  from?: TelegramUser
  text?: string
  reply_to_message?: {
    message_id: number
  }
}

export interface TelegramCallbackQuery {
  id: string
  from: TelegramUser
  message?: TelegramMessage
  data?: string
}

export interface TelegramUpdate {
  update_id: number
  message?: TelegramMessage
  callback_query?: TelegramCallbackQuery
}

export interface InlineKeyboardButton {
  text: string
  callback_data?: string
  url?: string
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][]
}

export interface TelegramClient {
  getMe(signal?: AbortSignal): Promise<TelegramUser>
  getUpdates(params: { offset?: number; timeout: number }, signal?: AbortSignal): Promise<TelegramUpdate[]>
  sendMessage(
    params: {
      chat_id: number
      text: string
      parse_mode?: 'HTML'
      reply_markup?: InlineKeyboardMarkup
      reply_parameters?: { message_id: number }
    },
    signal?: AbortSignal,
  ): Promise<TelegramMessage>
  editMessageText(
    params: {
      chat_id: number
      message_id: number
      text: string
      parse_mode?: 'HTML'
      reply_markup?: InlineKeyboardMarkup
    },
    signal?: AbortSignal,
  ): Promise<void>
  editMessageReplyMarkup(
    params: {
      chat_id: number
      message_id: number
      reply_markup: InlineKeyboardMarkup
    },
    signal?: AbortSignal,
  ): Promise<void>
  answerCallbackQuery(params: { callback_query_id: string; text?: string }, signal?: AbortSignal): Promise<void>
}

export class TelegramError extends Error {
  readonly method: string
  readonly status: number
  readonly retryAfter: number | undefined
  constructor(method: string, status: number, description: string, retryAfter?: number) {
    super(`telegram ${method}: ${description}`)
    this.method = method
    this.status = status
    this.retryAfter = retryAfter
  }
}

interface BotApiResponse<T> {
  ok: boolean
  result?: T
  error_code?: number
  description?: string
  parameters?: { retry_after?: number }
}

const REQUEST_TIMEOUT_MS = 20_000

export class HttpTelegramClient implements TelegramClient {
  readonly #base: string
  readonly #token: string

  constructor(token: string, apiBase = 'https://api.telegram.org') {
    this.#token = token
    this.#base = apiBase.replace(/\/+$/, '')
  }

  async #call<T>(method: string, body: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
    const ctl = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      ctl.abort()
    }, timeoutMs)
    const onAbort = () => ctl.abort(signal?.reason)
    signal?.addEventListener('abort', onAbort)
    if (signal?.aborted) onAbort()

    let res: Response
    try {
      res = await fetch(`${this.#base}/bot${this.#token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctl.signal,
      })
    } catch (err) {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (signal?.aborted) throw err
      if (timedOut) throw new TelegramError(method, 0, `timed out after ${timeoutMs / 1000}s`)
      // Never propagate raw error text if it might contain the request URL.
      const code =
        (err as { cause?: { code?: string }; code?: string })?.cause?.code ?? (err as { code?: string })?.code
      throw new TelegramError(method, 0, code ? `network error (${code})` : 'network error')
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }

    let parsed: BotApiResponse<T> | null = null
    try {
      parsed = (await res.json()) as BotApiResponse<T>
    } catch {
      parsed = null
    }
    if (!res.ok || !parsed?.ok) {
      const description = parsed?.description ?? `HTTP ${res.status}`
      const retryAfter = typeof parsed?.parameters?.retry_after === 'number' ? parsed.parameters.retry_after : undefined
      throw new TelegramError(method, parsed?.error_code ?? res.status, description, retryAfter)
    }
    return parsed.result as T
  }

  getMe(signal?: AbortSignal): Promise<TelegramUser> {
    return this.#call<TelegramUser>('getMe', {}, REQUEST_TIMEOUT_MS, signal)
  }

  getUpdates(params: { offset?: number; timeout: number }, signal?: AbortSignal): Promise<TelegramUpdate[]> {
    const body: Record<string, unknown> = {
      timeout: params.timeout,
      allowed_updates: ['message', 'callback_query'],
    }
    if (params.offset !== undefined) body.offset = params.offset
    const waitMs = Math.max(REQUEST_TIMEOUT_MS, (params.timeout + 15) * 1000)
    return this.#call<TelegramUpdate[]>('getUpdates', body, waitMs, signal)
  }

  sendMessage(
    params: {
      chat_id: number
      text: string
      parse_mode?: 'HTML'
      reply_markup?: InlineKeyboardMarkup
      reply_parameters?: { message_id: number }
    },
    signal?: AbortSignal,
  ): Promise<TelegramMessage> {
    return this.#call<TelegramMessage>('sendMessage', params, REQUEST_TIMEOUT_MS, signal)
  }

  async editMessageText(
    params: {
      chat_id: number
      message_id: number
      text: string
      parse_mode?: 'HTML'
      reply_markup?: InlineKeyboardMarkup
    },
    signal?: AbortSignal,
  ): Promise<void> {
    try {
      await this.#call<unknown>('editMessageText', params, REQUEST_TIMEOUT_MS, signal)
    } catch (err) {
      if (err instanceof TelegramError && err.message.toLowerCase().includes('message is not modified')) {
        return
      }
      throw err
    }
  }

  async editMessageReplyMarkup(
    params: {
      chat_id: number
      message_id: number
      reply_markup: InlineKeyboardMarkup
    },
    signal?: AbortSignal,
  ): Promise<void> {
    try {
      await this.#call<unknown>('editMessageReplyMarkup', params, REQUEST_TIMEOUT_MS, signal)
    } catch (err) {
      if (err instanceof TelegramError && err.message.toLowerCase().includes('message is not modified')) {
        return
      }
      throw err
    }
  }

  async answerCallbackQuery(params: { callback_query_id: string; text?: string }, signal?: AbortSignal): Promise<void> {
    const body: Record<string, unknown> = { callback_query_id: params.callback_query_id }
    if (params.text) body.text = params.text.slice(0, 180)
    await this.#call<unknown>('answerCallbackQuery', body, REQUEST_TIMEOUT_MS, signal)
  }
}
