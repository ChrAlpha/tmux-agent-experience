import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { older } from '../../src/contract.ts'
import { apply, collected, empty, label, sessions, stoppable, targetOf } from '../../src/view.ts'

describe('contract.older', () => {
  it('compares semver prefixes and accepts dev strings', () => {
    assert.equal(older('0.11.9', '0.12.0'), true)
    assert.equal(older('0.12.0', '0.12.0'), false)
    assert.equal(older('0.12.1-dev', '0.12.0'), false)
    assert.equal(older('dev', '0.12.0'), false)
  })
})

describe('view', () => {
  it('folds snapshots, events, panes and SessionEnd', () => {
    let v = apply(empty, {
      type: 'snapshot',
      seq: 1,
      sessions: [
        { id: 's1', agent: 'claude', state: 'idle', cwd: '/home/u/api', capabilities: ['send'] },
        {
          id: 's2',
          agent: 'codex',
          state: 'blocked',
          cwd: '/home/u/web',
          capabilities: ['answer', 'interrupt'],
          since: '2026-01-01T00:00:01Z',
        },
      ],
      panes: [
        {
          server: 'srv',
          id: '%1',
          target: 'work:0.0',
          window: 'backend',
          command: 'claude',
          agent: 'claude',
          session: 's1',
        },
      ],
    })
    assert.equal(v.sessions.size, 2)
    assert.equal(sessions(v)[0]?.id, 's2')
    const s1 = v.sessions.get('claude/s1')
    assert.ok(s1)
    assert.equal(label(v, s1), 'backend (api)')

    v = apply(v, {
      type: 'event',
      event: { seq: 2, time: '2026-01-01T00:00:05Z', agent: 'codex', session: 's2', event: 'SessionEnd' },
    })
    assert.equal(v.sessions.size, 1)
  })

  it('disambiguates shared session ids through pane target', () => {
    const v = apply(empty, {
      type: 'snapshot',
      seq: 1,
      sessions: [
        { id: 'dup', agent: 'claude', state: 'idle' },
        { id: 'dup', agent: 'codex', state: 'idle' },
      ],
      panes: [{ server: 'srv', id: '%4', agent: 'codex', session: 'dup' }],
    })
    const codex = v.sessions.get('codex/dup')
    assert.ok(codex)
    assert.equal(targetOf(v, codex), 'srv:%4')
  })

  it('evaluates collected and stoppable consistently with tmag', () => {
    const base = {
      id: 's1',
      agent: 'claude',
      state: 'idle' as const,
      turn: 't1',
      capabilities: ['interrupt'],
      requests: [],
    }
    assert.equal(collected({ ...base, answered: { to: { agent: 'codex', session: 'c1' }, turn: 't1' } }), true)
    assert.equal(
      collected({ ...base, kind: 'error', answered: { to: { agent: 'codex', session: 'c1' }, turn: 't1' } }),
      false,
    )
    assert.equal(stoppable({ ...base, state: 'working' }), true)
    assert.equal(stoppable({ ...base, state: 'working', kind: 'background' }), false)
  })
})
