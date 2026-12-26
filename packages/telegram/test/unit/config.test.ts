import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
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

  it('rejects unexpected CLI arguments without echoing potential secrets', () => {
    const cliPath = fileURLToPath(new URL('../../src/cli.ts', import.meta.url))
    for (const arg of ['--token=SECRET_SENTINEL_123', 'SECRET_SENTINEL_456']) {
      const res = spawnSync(process.execPath, [cliPath, arg], { encoding: 'utf8' })
      assert.equal(res.status, 2)
      assert.equal(res.stdout.includes('SECRET_SENTINEL'), false)
      assert.equal(res.stderr.includes('SECRET_SENTINEL'), false)
    }
  })
})

describe('HttpTelegramClient transport safety', () => {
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

  it('aborts cleanly if the response body stalls after headers arrive', async () => {
    const srv = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.write('{"ok":true,')
      // Intentionally stall without ending the response body.
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    const addr = srv.address()
    assert.ok(addr && typeof addr === 'object')
    const tg = new HttpTelegramClient('123:tok', `http://127.0.0.1:${addr.port}`)
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 80)
    try {
      await assert.rejects(() => tg.getMe(ctl.signal))
    } finally {
      clearTimeout(timer)
      srv.closeAllConnections()
      await new Promise<void>((r) => srv.close(() => r()))
    }
  })
})
