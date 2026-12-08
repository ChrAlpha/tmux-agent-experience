import { describe, expect, it } from 'vitest'
import { collected, count, follow, glyphOf, iconOf, left, needs, onward, treeOf, triage } from './attention'
import type { Place, Session } from './contract'

const session = (id: string, state: Session['state'], extra: Partial<Session> = {}): Session => ({
  id,
  agent: 'claude',
  state,
  since: '2026-12-03T10:00:00Z',
  capabilities: [],
  requests: [],
  subagents: [],
  owes: [],
  ...extra,
})

const asker = { agent: 'claude', session: 'lead' }

// The page's icon says what its badges say: whether something asks, else
// whether something waits, as the person's tab or window shows it.
describe('iconOf', () => {
  it('marks the icon in the colour of asks while something asks, in the accent while turns only ended', () => {
    const asks = { s: session('a', 'blocked', { requests: [{ id: 'r', kind: 'permission' }] }) }
    const ended = { s: session('b', 'idle', { turn: 't2' }) }
    const failed = { s: session('c', 'idle', { turn: 't3', kind: 'error' }) }
    expect(iconOf([])).toBe('/favicon.svg')
    expect(iconOf([ended])).toBe('/favicon-waiting.svg')
    expect(iconOf([ended, failed])).toBe('/favicon-waiting.svg')
    expect(iconOf([ended, asks])).toBe('/favicon-blocked.svg')
    expect(iconOf([asks])).toBe('/favicon-blocked.svg')
  })
})

// What waits on the person is what asks, and a turn that ended for them:
// one an agent's ask started and collects does not, unless it failed.
describe('needs', () => {
  it('says why a session waits on the person', () => {
    const seen = { old: 't1' }
    expect(needs(session('a', 'blocked', { requests: [{ id: 'r', kind: 'permission' }] }), seen)).toBe('asks')
    expect(needs(session('b', 'idle', { turn: 't2' }), seen)).toBe('done')
    expect(needs(session('c', 'idle', { turn: 't2', kind: 'error', reason: 'rate_limit' }), seen)).toBe('failed')
    expect(needs(session('old', 'idle', { turn: 't1' }), seen), 'a turn the person saw').toBeNull()
    expect(needs(session('d', 'working', { turn: 't2' }), seen)).toBeNull()
    expect(needs(session('e', 'unknown'), seen)).toBeNull()
    expect(needs(session('f', 'idle'), seen), 'no turn yet').toBeNull()
  })

  it('leaves to the agent that asked the turn that answered it', () => {
    const answered = { to: asker, turn: 't2' }
    expect(needs(session('w', 'idle', { turn: 't2', answered }), {})).toBeNull()
    expect(collected(session('w', 'idle', { turn: 't2', answered }))).toBe(true)
    // A later turn, which the person may have prompted, waits on them.
    expect(needs(session('w', 'idle', { turn: 't3', answered }), {})).toBe('done')
    // A turn that answered and failed is the person's to fix.
    expect(needs(session('w', 'idle', { turn: 't2', answered, kind: 'error' }), {})).toBe('failed')
  })

  it('counts only what asks until what the person saw is known', () => {
    expect(needs(session('a', 'blocked'), null)).toBe('asks')
    expect(needs(session('b', 'idle', { turn: 't2' }), null)).toBeNull()
  })
})

describe('triage', () => {
  it('orders what asks, then what ended, each the longest waiting first', () => {
    const at = (m: number) => `2026-12-03T10:0${m}:00Z`
    const waits = [
      { s: session('done-late', 'idle', { since: at(5) }) },
      { s: session('asks-late', 'blocked', { since: at(4) }) },
      { s: session('done-early', 'idle', { since: at(1) }) },
      { s: session('asks-early', 'blocked', { since: at(2) }) },
    ]
    expect(triage(waits).map((e) => e.s.id)).toEqual(['asks-early', 'asks-late', 'done-early', 'done-late'])
  })
})

describe('onward', () => {
  const c1 = {}
  const c2 = {}
  const waits = [
    { c: c1, s: session('a', 'blocked') },
    { c: c2, s: session('a', 'idle') },
    { c: c1, s: session('b', 'idle') },
  ]
  it('goes on to the next that waits, from the first after the last', () => {
    expect(onward(waits, c1, 'a')).toBe(waits[1])
    expect(onward(waits, c2, 'a'), 'the same id on another computer is another session').toBe(waits[2])
    expect(onward(waits, c1, 'b')).toBe(waits[0])
  })
  it('goes to the first from one that does not wait, and nowhere from the only one', () => {
    expect(onward(waits, c1, 'z')).toBe(waits[0])
    expect(onward(waits.slice(0, 1), c1, 'a')).toBeUndefined()
  })
})

// A project lists its sessions each in its order, but those a session
// among them started, which follow it, set in.
describe('follow', () => {
  const by = (id: string, agent = 'claude') => ({ started_by: { agent, session: id } })
  const order = (a: { s: Session }, b: { s: Session }) => a.s.id.localeCompare(b.s.id)
  const rows = (entries: { s: Session }[]) =>
    follow(entries, order).map(({ e, inset }) => `${inset ? '  ' : ''}${e.s.id}`)

  it('puts the sessions a session started right after it, at one depth', () => {
    const entries = [
      { s: session('w2', 'working', by('lead')) },
      { s: session('alone', 'idle') },
      { s: session('lead', 'idle') },
      { s: session('w1', 'working', by('lead')) },
      { s: session('w1-review', 'working', by('w1')) },
    ]
    expect(rows(entries)).toEqual(['alone', 'lead', '  w1', '  w1-review', '  w2'])
  })

  it('lists in its order a session whose starter it does not list', () => {
    // Its starter ended, waits on the person, or runs in another project;
    // a starter of another agent with the same id is another session.
    const entries = [{ s: session('b', 'idle', by('gone')) }, { s: session('a', 'idle', by('a2', 'codex')) }]
    expect(rows([...entries, { s: session('a2', 'idle') }])).toEqual(['a', 'a2', 'b'])
  })

  it('lists sessions that started one another in a ring once each', () => {
    const entries = [{ s: session('x', 'idle', by('y')) }, { s: session('y', 'idle', by('x')) }]
    expect(rows(entries)).toEqual(['x', '  y'])
  })
})

// The places agents left: one per work tree, where none runs now, the
// latest first.
describe('left', () => {
  const place = (dir: string, at: string, top?: string): Place => ({
    dir,
    at: `2026-12-03T${at}:00Z`,
    ...(top ? { repo: { top, main: '/r' } } : {}),
  })

  it('keeps one place per work tree, the latest first, but those agents run in', () => {
    const places = [
      place('/r', '09:00', '/r'),
      place('/r/.worktrees/a/src', '10:00', '/r/.worktrees/a'),
      place('/r/.worktrees/a', '09:30', '/r/.worktrees/a'),
      place('/r/.worktrees/b', '11:00', '/r/.worktrees/b'),
      place('/tmp/scratch', '08:00'),
    ]
    // The main worktree is busy; its other work trees are left all the same.
    expect(left(places, new Set(['/r'])).map((p) => p.dir)).toEqual([
      '/r/.worktrees/b',
      '/r/.worktrees/a/src',
      '/tmp/scratch',
    ])
    expect(left(places, new Set(['/tmp/scratch', '/r/.worktrees/a', '/r/.worktrees/b'])).map((p) => p.dir)).toEqual([
      '/r',
    ])
  })

  it('keeps a place by its work tree, or by itself out of any', () => {
    expect(treeOf(place('/r/.worktrees/a/src', '10:00', '/r/.worktrees/a'))).toBe('/r/.worktrees/a')
    expect(treeOf(place('/tmp/x', '10:00'))).toBe('/tmp/x')
  })
})

describe('glyphOf', () => {
  it('draws what waits on the person by why it waits', () => {
    expect(glyphOf(session('a', 'blocked'), 'asks', false)).toBe('blocked')
    expect(glyphOf(session('a', 'idle', { kind: 'error' }), 'failed', false)).toBe('failed')
    expect(glyphOf(session('a', 'idle'), 'done', false)).toBe('unseen')
  })

  it('draws the rest by state, a working one quiet where the page guesses it waits', () => {
    expect(glyphOf(session('a', 'working'), null, false)).toBe('working')
    expect(glyphOf(session('a', 'working'), null, true)).toBe('quiet')
    expect(glyphOf(session('a', 'unknown'), null, false)).toBe('starting')
    expect(glyphOf(session('a', 'idle'), null, false)).toBe('idle')
  })
})

describe('count', () => {
  it('counts each session once, working, quiet and starting together, and no idle one or place', () => {
    expect(count(['blocked', 'blocked', 'failed', 'unseen', 'working', 'quiet', 'starting', 'idle', 'place'])).toEqual({
      blocked: 2,
      failed: 1,
      working: 3,
      unseen: 1,
    })
  })
})
