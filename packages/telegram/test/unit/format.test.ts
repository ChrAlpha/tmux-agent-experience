import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { minimum } from '../../src/contract.ts'
import {
  clientLink,
  escapeBounded,
  formatFinishedMessage,
  formatRequestCard,
  formatSessionList,
  MAX_CARD_LENGTH,
  MAX_MESSAGE_LENGTH,
} from '../../src/format.ts'
import { apply, empty } from '../../src/view.ts'

describe('format', () => {
  it('README names the same minimum tmag release as contract.ts', () => {
    const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8')
    assert.ok(readme.includes(`You need tmag ${minimum} or later`))
  })

  it('builds tmag-client deep links for root and named computers', () => {
    assert.equal(clientLink('https://box.ts.net/', 'abc', 'req1'), 'https://box.ts.net/#/s/abc/r/req1')
    assert.equal(clientLink('https://box.ts.net/#/mini/', 'abc', 'req1'), 'https://box.ts.net/#/mini/s/abc/r/req1')
    assert.equal(clientLink('https://box.ts.net/#/', 'abc'), 'https://box.ts.net/#/s/abc')
    assert.equal(clientLink(undefined, 'abc'), undefined)
  })

  it('escapes HTML safely and enforces strict length caps even on entity-heavy input', () => {
    const { html, cut } = escapeBounded('&'.repeat(2000), 200)
    assert.equal(cut, true)
    assert.ok(html.length <= 200)
    assert.ok(!html.endsWith('&…') && !html.endsWith('&amp…'))

    const v = apply(empty, {
      type: 'snapshot',
      seq: 1,
      sessions: [{ id: 's1', agent: 'claude', state: 'blocked', cwd: '/tmp/<repo>&x', capabilities: ['answer'] }],
    })
    const s = v.sessions.get('claude/s1')
    assert.ok(s)
    const card = formatRequestCard(
      v,
      s,
      { id: 'r1', kind: 'permission', tool: 'Bash' },
      { command: `<script>&${'&'.repeat(4000)}</script>`, description: 'Run <b>cmd</b>' },
      true,
    )
    assert.ok(card.length <= MAX_CARD_LENGTH)
    assert.ok(!card.includes('<script>'))
    assert.ok(card.includes('&lt;script&gt;'))
    assert.equal((card.match(/<pre>/g) ?? []).length, (card.match(/<\/pre>/g) ?? []).length)
  })

  it('formats question and plan summaries with tmag-client/tmux guidance', () => {
    const v = apply(empty, {
      type: 'snapshot',
      seq: 1,
      sessions: [{ id: 's1', agent: 'claude', state: 'blocked', cwd: '/tmp/app', capabilities: ['answer'] }],
    })
    const s = v.sessions.get('claude/s1')
    assert.ok(s)

    const q = formatRequestCard(
      v,
      s,
      { id: 'rq', kind: 'question', tool: 'AskUserQuestion' },
      { questions: [{ question: 'Pick env?', options: [{ label: 'staging' }, { label: 'prod' }] }] },
      false,
    )
    assert.ok(q.includes('Pick env?'))
    assert.ok(q.includes('• staging'))
    assert.ok(q.includes('Answer in tmag-client or tmux.'))

    const p = formatRequestCard(v, s, { id: 'rp', kind: 'plan' }, { plan: '1. Step one\n2. Step two' }, false)
    assert.ok(p.includes('2 lines'))
    assert.ok(p.includes('Review and decide in tmag-client or tmux.'))
  })

  it('bounds finished replies and large session lists within Telegram limits', () => {
    const many = Array.from({ length: 120 }, (_, i) => ({
      id: `session-${String(i).padStart(4, '0')}`,
      agent: 'claude',
      state: 'idle' as const,
      cwd: `/tmp/project-${i}`,
    }))
    const v = apply(empty, { type: 'snapshot', seq: 1, sessions: many })
    const list = formatSessionList(v)
    assert.ok(list.length <= MAX_MESSAGE_LENGTH)
    assert.ok(list.includes('more sessions'))

    const first = v.sessions.values().next().value
    assert.ok(first)
    const fin = formatFinishedMessage(v, first, 'x'.repeat(5000))
    assert.ok(fin.length <= MAX_MESSAGE_LENGTH)
    assert.ok(fin.includes('reply truncated'))
  })

  it('disambiguates parallel Codex session IDs sharing their first eight characters and shared IDs across agents', () => {
    const v = apply(empty, {
      type: 'snapshot',
      seq: 1,
      sessions: [
        { id: '019a1fda-0001-7000-8000-000000000001', agent: 'codex', state: 'working', cwd: '/tmp/a' },
        { id: '019a1fda-0002-7000-8000-000000000002', agent: 'codex', state: 'idle', cwd: '/tmp/b' },
        { id: 'same-id-1234', agent: 'claude', state: 'idle', cwd: '/tmp/c' },
        { id: 'same-id-1234', agent: 'pi', state: 'idle', cwd: '/tmp/d' },
      ],
      panes: [
        { server: 'srv', id: '%1', agent: 'claude', session: 'same-id-1234' },
        { server: 'srv', id: '%2', agent: 'pi', session: 'same-id-1234' },
      ],
    })
    const list = formatSessionList(v)
    assert.ok(list.includes('<code>019a1fda-0001</code>'))
    assert.ok(list.includes('<code>019a1fda-0002</code>'))
    assert.ok(list.includes('<code>srv:%1</code>'))
    assert.ok(list.includes('<code>srv:%2</code>'))
  })
})
