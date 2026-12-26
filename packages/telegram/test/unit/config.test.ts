import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ConfigError, loadConfig } from '../../src/config.ts'
import { HttpTelegramClient } from '../../src/telegram.ts'

describe('config', () => {
  const validEnv: NodeJS.ProcessEnv = {
    TELEGRAM_BOT_TOKEN: '123456:secret-bot-token',
    TELEGRAM_USER_ID: '987654321',
    TMAG_TOKEN: 'tmag-secret-token',
  }

  it('loads required env vars and applies single defaults', () => {
    const cfg = loadConfig(validEnv)
    assert.equal(cfg.telegramUserId, 987654321)
    assert.equal(cfg.tmagUrl, 'http://127.0.0.1:7777')
    assert.equal(cfg.telegramApiBase, 'https://api.telegram.org')
    assert.equal(cfg.tmagClientUrl, undefined)
  })

  it('rejects negative group chat IDs and non-numeric TELEGRAM_USER_ID', () => {
    assert.throws(() => loadConfig({ ...validEnv, TELEGRAM_USER_ID: '-100123456' }), ConfigError)
    assert.throws(() => loadConfig({ ...validEnv, TELEGRAM_USER_ID: 'alice' }), ConfigError)
    assert.throws(() => loadConfig({ ...validEnv, TELEGRAM_USER_ID: '0' }), ConfigError)
  })

  it('rejects missing secrets and non-http URLs', () => {
    assert.throws(() => loadConfig({ ...validEnv, TELEGRAM_BOT_TOKEN: '' }), ConfigError)
    assert.throws(() => loadConfig({ ...validEnv, TMAG_TOKEN: '' }), ConfigError)
    assert.throws(() => loadConfig({ ...validEnv, TMAG_URL: 'ftp://example.com' }), ConfigError)
    assert.throws(() => loadConfig({ ...validEnv, TMAG_CLIENT_URL: 'javascript:alert(1)' }), ConfigError)
  })
})

describe('HttpTelegramClient secret redaction', () => {
  it('never leaks TELEGRAM_BOT_TOKEN in network error messages', async () => {
    const secret = '999999:SUPER_SECRET_BOT_TOKEN_XYZ'
    const tg = new HttpTelegramClient(secret, 'http://127.0.0.1:1')
    await assert.rejects(
      () => tg.getMe(),
      (err: unknown) => {
        assert.ok(err instanceof Error)
        assert.ok(!err.message.includes(secret), `error leaked bot token: ${err.message}`)
        assert.ok(err.message.startsWith('telegram getMe:'))
        return true
      },
    )
  })
})
