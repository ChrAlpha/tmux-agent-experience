import { describe, expect, it } from 'vitest'
import type { Event, Running, Session, Turn, WatchDoc } from './contract'
import {
  ago,
  apply,
  cut,
  done,
  empty,
  ended,
  find,
  firstSeen,
  follows,
  helpers,
  kept,
  label,
  look,
  type Pulse,
  paneOf,
  promptNames,
  type Sent,
  sessions,
  settled,
  shared,
  span,
  status,
  step,
  stoppable,
  ties,
  told,
  unwritten,
  type View,
  windowLabel,
} from './view'

const session = (id: string, state: Session['state'], extra: Partial<Session> = {}): Partial<Session> => ({
  id,
  agent: 'claude',
  state,
  since: '2026-11-13T10:00:00Z',
  capabilities: ['send'],
  ...extra,
})
const event = (seq: number, name: string, s: string, extra: Partial<Event> = {}): WatchDoc => ({
  type: 'event',
  event: { seq, time: '2026-11-13T11:00:00Z', event: name, agent: 'claude', session: s, ...extra },
})

// The page rebuilds what `tmag list --json` reports from the watch alone, as
// tmag's end-to-end follower does.
describe('apply', () => {
  it('follows a snapshot, events and a panes document', () => {
    let v = apply(empty, {
      type: 'snapshot',
      seq: 7,
      sessions: [session('a', 'idle'), session('b', 'working')],
      panes: [{ server: 's', id: '%1', session: 'a', agent: 'claude', target: 'main:1.0' }],
    })
    expect(v.sessions.size).toBe(2)
    expect(find(v, 'a')?.requests).toEqual([])
    expect(paneOf(v, find(v, 'a') as Session)?.target).toBe('main:1.0')

    expect(apply(v, event(8, 'Send', 'a')), 'an event without a state changes nothing').toBe(v)
    v = apply(
      v,
      event(9, 'PermissionRequest', 'a', {
        state: 'blocked',
        kind: 'permission',
        requests: [{ id: 'r1', kind: 'permission', tool: 'Bash' }],
      }),
    )
    expect(find(v, 'a')).toMatchObject({ state: 'blocked', since: '2026-11-13T11:00:00Z' })
    expect(find(v, 'a')?.requests[0]?.tool).toBe('Bash')

    const b = find(v, 'b')
    v = apply(v, event(10, 'PreToolUse', 'a', { state: 'blocked', kind: 'permission', time: '2026-11-13T11:05:00Z' }))
    expect(find(v, 'a')?.since, 'the same state keeps its start').toBe('2026-11-13T11:00:00Z')
    expect(find(v, 'a')?.requests, 'a field left out is empty').toEqual([])
    expect(find(v, 'b'), 'a session no event reports stays the same object').toBe(b)
    v = apply(v, event(11, 'Stop', 'a', { state: 'idle', since: '2026-11-13T11:06:00Z' }))
    expect(find(v, 'a')?.since, "an event's own since wins").toBe('2026-11-13T11:06:00Z')

    v = apply(v, event(12, 'SessionEnd', 'b'))
    expect(apply(v, event(13, 'Exit', 'c'))).toBe(v)
    expect([...v.sessions.keys()]).toEqual(['claude/a'])

    v = apply(v, { type: 'panes', panes: [] })
    expect(paneOf(v, find(v, 'a') as Session)).toBeUndefined()
    v = apply(v, { type: 'snapshot', seq: 20 })
    expect(v.sessions.size, 'a snapshot replaces every session').toBe(0)
  })
})

describe('sessions', () => {
  it('lists blocked, working, then idle, the latest change first', () => {
    const v = apply(empty, {
      type: 'snapshot',
      seq: 1,
      sessions: [
        session('idle-old', 'idle', { since: '2026-11-13T09:00:00Z' }),
        session('working', 'working'),
        session('idle-new', 'idle', { since: '2026-11-13T12:00:00Z' }),
        session('blocked', 'blocked'),
      ],
    })
    expect(sessions(v).map((s) => s.id)).toEqual(['blocked', 'working', 'idle-new', 'idle-old'])
  })
})

describe('helpers', () => {
  it('counts the subagents an event reports', () => {
    let v = apply(empty, { type: 'snapshot', seq: 1, sessions: [session('a', 'working')] })
    expect(helpers(find(v, 'a') as Session)).toBe('')
    v = apply(v, event(2, 'SubagentStart', 'a', { state: 'working', subagents: ['s1'] }))
    expect(helpers(find(v, 'a') as Session)).toBe('1 subagent')
    v = apply(v, event(3, 'SubagentStart', 'a', { state: 'working', subagents: ['s1', 's2'] }))
    expect(helpers(find(v, 'a') as Session)).toBe('2 subagents')
  })
})

describe('ended', () => {
  it('says the turn tmag names ended where the session is idle or runs only background tasks', () => {
    const s = (state: Session['state'], kind?: string) =>
      ({ ...session('a', state, { kind }), requests: [] }) as Session
    expect(ended(s('idle'))).toBe(true)
    expect(ended(s('idle', 'error'))).toBe(true)
    expect(ended(s('working', 'background')), 'its turn ended with its reply').toBe(true)
    expect(ended(s('working'))).toBe(false)
    expect(ended(s('working', 'compacting'))).toBe(false)
    expect(ended(s('blocked', 'permission'))).toBe(false)
    expect(ended(s('unknown'))).toBe(false)
  })
})

describe('stoppable', () => {
  it("offers Stop where tmag's gate would carry an interrupt", () => {
    const s = (state: Session['state'], kind?: string, capabilities = ['interrupt']) =>
      ({ ...session('a', state, { kind, capabilities }), requests: [] }) as Session
    expect(stoppable(s('working'))).toBe(true)
    expect(stoppable(s('blocked', 'permission'))).toBe(true)
    expect(stoppable(s('working', 'background')), 'its turn ended, only background tasks run').toBe(false)
    expect(stoppable(s('idle'))).toBe(false)
    expect(stoppable(s('working', undefined, ['send'])), 'no channel carries an interrupt').toBe(false)
  })
})

describe('settled', () => {
  let n = 0
  const turn = (...prompts: (string | Turn['prompts'][number])[]): Turn => ({
    id: `t${++n}`,
    prompts: prompts.map((p) => (typeof p === 'string' ? { text: p } : p)),
    reply: '',
  })
  const at = (state: Session['state'], since: string, kind?: string) =>
    ({ ...session('a', state, { since, kind }), requests: [] }) as Session
  const sent: Sent = { id: 1, text: 'yes', seen: new Set(), ended: false, since: '2026-11-13T10:00:00Z' }
  const working = at('working', '2026-11-13T10:00:00Z')
  const unread = (...of: Parameters<typeof settled>) => settled(...of).unread

  it('keeps a prompt until the turns show one of its words that they did not hold as it went', () => {
    const before = [turn('yes'), turn('go on')]
    const p = { ...sent, seen: new Set(told(before, 'yes')) }
    expect(unread([p], before, working)).toEqual([p])
    const came = turn(' yes\n')
    const { ours, unread: left } = settled([p], [...before, came], working)
    expect(left).toEqual([])
    expect([...ours]).toEqual([[promptNames(came)[0], 1]])
  })

  it('tells it from others of its words, whatever a read of a long turn leaves out', () => {
    const given = (m: number, more = {}) => ({ text: 'yes', at: `2026-11-13T10:0${m}:00Z`, ...more })
    const long = (...prompts: Turn['prompts']): Turn => ({ id: 'long', prompts, reply: '' })
    const go = { text: 'go', at: '2026-11-13T10:00:00Z' }
    const p = { ...sent, seen: new Set(told([long(go, given(1))], 'yes')) }
    // The read leaves the earlier one out as the one sent comes in.
    const now = long(go, given(2, { from: 'peer' }))
    const first = settled([p], [now], working)
    expect([...first.ours]).toEqual([[promptNames(now)[1], 1]])
    // Two sent alike are two prompts, and a task's at the same time is none of them.
    const again = { ...sent, seen: new Set(told([now], 'yes')) }
    const [b, c] = [
      { ...again, id: 2 },
      { ...again, id: 3 },
    ] as const
    const task = given(3, { from: 'task' })
    expect(unread([b, c], [long(go, given(2), task)], working, first.ours)).toEqual([b, c])
    const both = long(go, given(2), task, given(3))
    const second = settled([b, c], [both], working, first.ours)
    expect(second.unread).toEqual([c])
    expect([...second.ours]).toEqual([
      [promptNames(now)[1], 1],
      [promptNames(both)[3], 2],
    ])
  })

  it('names a prompt alike in each read of its turn, though it says no time and others go before it', () => {
    const long = (...texts: string[]): Turn => ({ id: 'long', prompts: texts.map((text) => ({ text })), reply: '' })
    const before = promptNames(long('go', 'b', 'c', 'yes'))
    expect(promptNames(long('go', 'c', 'yes', 'no')).slice(0, 3)).toEqual([before[0], before[2], before[3]])
    expect(new Set(promptNames(long('go', 'yes', 'yes'))).size).toBe(3)
  })

  it('lets a prompt go once the session went idle since it was sent', () => {
    expect(unread([sent], [], at('idle', '2026-11-13T10:00:00Z')), 'still the idle it was sent in').toEqual([sent])
    expect(unread([sent], [], at('working', '2026-11-13T10:01:00Z'))).toEqual([sent])
    expect(unread([sent], [], at('idle', '2026-11-13T10:02:00Z')), 'the turn it started has ended').toEqual([])
    expect(unread([sent], [], undefined), 'a session that ended shows as such').toEqual([sent])
  })

  it('lets a prompt go once a turn ended since it was sent, background tasks running on', () => {
    expect(unread([sent], [], at('working', '2026-11-13T10:02:00Z', 'background'))).toEqual([])
    const after = { ...sent, ended: true, since: '2026-11-13T10:02:00Z' }
    expect(
      unread([after], [], at('working', '2026-11-13T10:02:00Z', 'background')),
      'sent after that turn ended',
    ).toEqual([after])
  })
})

describe('follows', () => {
  it('follows a prompt into the turns, not a slash command', () => {
    expect(follows('fix the test')).toBe(true)
    expect(follows(' /compact')).toBe(false)
  })
})

describe('unwritten', () => {
  it('says when the turn a session last ended has no reply yet', () => {
    const at = (state: Session['state'], turn?: string, kind?: string) =>
      ({ ...session('a', state, { turn, kind }), requests: [] }) as Session
    const turns: Turn[] = [
      { id: 't1', prompts: [], reply: 'done' },
      { id: 't2', prompts: [], reply: '' },
    ]
    expect(unwritten(at('idle', 't2'), turns)).toBe(true)
    expect(unwritten(at('working', 't2'), turns), 'a running turn writes on').toBe(false)
    expect(unwritten(at('working', 't2', 'background'), turns), 'it ended, background tasks running on').toBe(true)
    expect(unwritten(at('idle', 't3'), turns), 'its turns do not hold it yet').toBe(false)
    expect(unwritten(at('idle', 't1'), turns.slice(0, 1))).toBe(false)
    expect(unwritten(at('idle'), turns)).toBe(false)
  })
})

describe('cut', () => {
  const turn = (reply: string, more: Partial<Turn> = {}): Turn => ({ id: 't', prompts: [], reply, ...more })

  it('is what tmag says of a reply', () => {
    expect(cut(turn('short', { cut: true }))).toBe(true)
    expect(cut(turn(`${'a'.repeat(16 * 1024 - 3)}…`, { cut: false }))).toBe(false)
    expect(cut(turn(`${'a'.repeat(16 * 1024 - 3)}…`))).toBe(false)
  })
})

describe('ago', () => {
  it('says how long ago, in its largest unit', () => {
    const now = Date.parse('2026-11-13T12:00:00Z')
    expect(ago('2026-11-13T11:59:55Z', now)).toBe('now')
    expect(ago('2026-11-13T11:59:15Z', now)).toBe('now')
    expect(ago('2026-11-13T11:59:00Z', now)).toBe('1m')
    expect(ago('2026-11-13T09:00:00Z', now)).toBe('3h')
    expect(ago('2026-11-10T12:00:00Z', now)).toBe('3d')
    expect(ago(undefined, now)).toBe('')
  })
})

// What the person saw is the turn a session last ended while they looked: a
// turn that ends unseen is done, and a computer seen for the first time
// counts what its sessions last ended as seen.
describe('seen', () => {
  const view = (...ss: Partial<Session>[]) => apply(empty, { type: 'snapshot', seq: 1, sessions: ss })
  it('is done when a turn ends unseen', () => {
    const v = view(session('a', 'idle', { turn: 't1' }), session('b', 'working', { turn: 't2' }))
    const seen = firstSeen(v)
    expect(seen).toEqual({ a: 't1' })
    const a = find(v, 'a') as Session
    expect(done(a, seen)).toBe(false)
    const after = apply(v, event(2, 'Stop', 'b', { state: 'idle', turn: 't2' }))
    const b = find(after, 'b') as Session
    expect(done(b, seen), 'a turn that ran unseen').toBe(true)
    expect(look(seen, find(v, 'b') as Session), 'a running turn is not seen yet').toBe(seen)
    const looked = look(seen, b)
    expect(done(b, looked)).toBe(false)
    expect(look(looked, b), 'nothing new').toBe(looked)
  })
  it('is seen, once it ended, while background tasks it left run on', () => {
    const v = view(session('a', 'working', { turn: 't1', kind: 'background' }), session('b', 'working', { turn: 't2' }))
    const seen = firstSeen(v)
    expect(seen, 'the turn a ended').toEqual({ a: 't1' })
    const looked = look({}, find(v, 'a') as Session)
    expect(looked).toEqual({ a: 't1' })
    const after = apply(v, event(2, 'SubagentStop', 'a', { state: 'idle', turn: 't1' }))
    expect(done(find(after, 'a') as Session, looked), 'seen as the background work ran').toBe(false)
  })
  it('keeps only the sessions a view shows', () => {
    const v = view(session('a', 'idle', { turn: 't1' }))
    const seen = { a: 't1', gone: 't9' }
    expect(kept(seen, v)).toEqual({ a: 't1' })
    expect(kept({ a: 't1' }, v)).toEqual({ a: 't1' })
  })
})

// A session that owes another is working for it; the one it owes waits for
// it, or asked it for a reply.
describe('ties', () => {
  it('names whom a session works for and whom it waits on', () => {
    const v = apply(empty, {
      type: 'snapshot',
      seq: 1,
      sessions: [
        session('api', 'working', {
          owes: [
            {
              id: 'o1',
              to: { agent: 'claude', session: 'web' },
              kind: 'final',
              depth: 1,
              since: '2026-11-13T10:00:00Z',
            },
          ],
        }),
        session('docs', 'idle', {
          owes: [
            {
              id: 'o2',
              to: { agent: 'claude', session: 'web' },
              kind: 'reply',
              depth: 1,
              since: '2026-11-13T10:00:00Z',
            },
          ],
        }),
        session('web', 'idle'),
      ],
    })
    const names = (id: string) => ties(v, find(v, id) as Session).map((t) => `${t.text} ${t.s.id}`)
    expect(names('api')).toEqual(['working for web'])
    expect(names('docs')).toEqual(['owes a reply to web'])
    expect(names('web')).toEqual(['waits for api', 'asked docs'])
  })
})

// An ask names its asker by agent and session: two agents may share an id.
describe('ties of agents that share an id', () => {
  it('names the asker the ask names', () => {
    const v = apply(empty, {
      type: 'snapshot',
      seq: 1,
      sessions: [
        session('same', 'idle'),
        { ...session('same', 'idle'), agent: 'codex' },
        session('pi-1', 'working', {
          agent: 'pi',
          owes: [
            {
              id: 'o1',
              to: { agent: 'codex', session: 'same' },
              kind: 'final',
              depth: 1,
              since: '2026-11-13T10:00:00Z',
            },
          ],
        }),
      ],
    })
    const pi = [...v.sessions.values()].find((s) => s.agent === 'pi') as Session
    expect(ties(v, pi).map((t) => `${t.text} ${t.s.agent}`)).toEqual(['working for codex'])
  })
})

describe('shared', () => {
  it('says when more than one agent runs a session by an id', () => {
    const v = apply(empty, {
      type: 'snapshot',
      seq: 1,
      sessions: [session('same', 'idle'), { ...session('same', 'idle'), agent: 'codex' }, session('own', 'idle')],
    })
    expect(shared(v, 'same')).toBe(true)
    expect(shared(v, 'own')).toBe(false)
  })
})

// A session keeps what tmag says of who started it, which ask it answered
// and when tmag last heard from it, as any field of a report.
describe('what a session reports of its ties and contact', () => {
  it('keeps started_by, answered and last_hook_at from a snapshot and from an event', () => {
    const tied = {
      started_by: { agent: 'codex', session: 'lead' },
      answered: { to: { agent: 'codex', session: 'lead' }, turn: 't1' },
      last_hook_at: '2026-11-13T10:00:30Z',
    }
    let v = apply(empty, { type: 'snapshot', seq: 1, sessions: [session('w', 'idle', { turn: 't1', ...tied })] })
    expect(find(v, 'w')).toMatchObject(tied)
    v = apply(v, event(2, 'Stop', 'w', { state: 'idle', turn: 't1', ...tied }))
    expect(find(v, 'w')).toMatchObject(tied)
    v = apply(v, event(3, 'UserPromptSubmit', 'w', { state: 'working', turn: 't2' }))
    expect(find(v, 'w')?.answered, 'an event reports a session in full').toBeUndefined()
  })
})

describe('status', () => {
  it('says what a session asks by its first request, a plan as one to approve', () => {
    const blocked = (kind: string) =>
      session('b', 'blocked', { kind: 'permission', requests: [{ id: 'r', kind }] }) as Session
    expect(status(blocked('plan'))).toBe('asks to approve a plan')
    expect(status(blocked('question'))).toBe('asks a question')
    expect(status(blocked('permission'))).toBe('asks permission')
    expect(status(session('u', 'unknown') as Session)).toBe('no state yet')
  })
})

describe('ties of a session an agent started, and of its answer', () => {
  it('names the session that started it, and the one its last turn answered while it is the last', () => {
    const lead = { agent: 'claude', session: 'lead' }
    const v = apply(empty, {
      type: 'snapshot',
      seq: 1,
      sessions: [
        session('lead', 'working'),
        session('w', 'idle', { turn: 't2', started_by: lead, answered: { to: lead, turn: 't2' } }),
        session('w2', 'idle', { turn: 't3', started_by: lead, answered: { to: lead, turn: 't2' } }),
        session('orphan', 'idle', { started_by: { agent: 'claude', session: 'gone' } }),
      ],
    })
    const words = (id: string) => ties(v, find(v, id) as Session).map((t) => `${t.text} ${t.s.id}`)
    expect(words('w')).toEqual(['answered lead', 'started by lead'])
    expect(words('w2')).toEqual(['started by lead'])
    expect(words('orphan'), 'a starter the page does not show').toEqual([])
  })
})

// A window's name labels its session where the person or a start gave it
// one: what tmux named it after the pane's command, or a name its place
// already says, labels nothing.
describe('label', () => {
  it('names a session by its window where its window was named', () => {
    const pane = { server: 'x', id: '%1', command: 'claude', agent: 'claude', session: 'a' }
    expect(windowLabel({ ...pane, window: 'reviewer-1' })).toBe('reviewer-1')
    expect(windowLabel({ ...pane, window: 'claude' })).toBe('')
    expect(windowLabel({ ...pane, window: 'api' }, ['api', undefined])).toBe('')
    expect(windowLabel({ ...pane, window: '  ' })).toBe('')
    expect(windowLabel(undefined)).toBe('')
    const v = apply(empty, {
      type: 'snapshot',
      seq: 1,
      sessions: [session('a', 'idle')],
      panes: [{ ...pane, window: 'fix-auth' }],
    })
    expect(label(v, find(v, 'a') as Session, ['api', 'main', 'api'])).toBe('fix-auth')
    expect(label(v, find(v, 'a') as Session, ['api', 'fix-auth']), 'a branch the place says').toBe('')
  })
})

describe('span', () => {
  it('says a duration in its largest unit, short or in words', () => {
    expect(span(4 * 60_000 + 59_000)).toBe('4m')
    expect(span(61 * 60_000)).toBe('1h')
    expect(span(26 * 3_600_000, true)).toBe('1 day')
    expect(span(60_000, true)).toBe('1 minute')
    expect(span(7 * 60_000, true)).toBe('7 minutes')
  })
})

// What a working session's line says it does, by what tmag read of what it
// runs, on the computer's clock.
describe('step', () => {
  const host = Date.parse('2026-11-13T10:10:00Z')
  // The page's clock runs a minute behind the computer's.
  const received = host - 60_000
  const working = (extra: Partial<Session> = {}) =>
    find(
      apply(empty, { type: 'snapshot', seq: 1, sessions: [session('w', 'working', { turn: 't1', ...extra })] }),
      'w',
    ) as Session
  const pane = { server: 'x', id: '%1', command: 'claude', agent: 'claude', session: 'w' }
  const viewOf = (s: Session, others: Partial<Session>[] = []): View =>
    apply(empty, { type: 'snapshot', seq: 1, sessions: [s, ...others], panes: [pane] })
  const pulse = (r: Partial<Running>): Pulse => ({
    at: host,
    received,
    runs: new Map([['claude/w', { id: 'w', agent: 'claude', state: 'working', turn: 't1', calls: [], ...r }]]),
  })
  const at = (ago: number) => new Date(host - ago).toISOString()

  it('says the oldest call that ran a minute, and how many more did', () => {
    const s = working()
    const p = pulse({
      calls: [
        { tool: 'Bash', since: at(4 * 60_000) },
        { tool: 'Read', since: at(30_000) },
        { tool: 'Task', since: at(2 * 60_000), agent: 'sub' },
      ],
    })
    expect(step(viewOf(s), s, p, true, received)).toEqual({
      text: 'Bash 4m +1',
      kind: 'call',
      ms: 4 * 60_000,
      tool: 'Bash',
      more: 1,
    })
    // Twenty seconds later by the page, on the computer's clock.
    expect(step(viewOf(s), s, p, true, received + 20_000)?.text).toBe('Bash 4m +1')
    // A clock that ticks behind the read counts from the read.
    expect(step(viewOf(s), s, p, true, received - 14_000)?.text).toBe('Bash 4m +1')
    expect(step(viewOf(s), s, pulse({ calls: [{ tool: 'Read', since: at(30_000) }] }), true, received)).toBeNull()
  })

  it('says nothing of another turn, of a read past half a minute, or without one', () => {
    const s = working()
    const p = pulse({ calls: [{ tool: 'Bash', since: at(4 * 60_000) }], turn: 't0' })
    expect(step(viewOf(s), s, p, true, received)).toBeNull()
    const fresh = pulse({ calls: [{ tool: 'Bash', since: at(4 * 60_000) }] })
    expect(step(viewOf(s), s, fresh, true, received + 31_000)).toBeNull()
    expect(step(viewOf(s), s, undefined, true, received)).toBeNull()
  })

  it('says its subagents where no call ran a minute', () => {
    const s = working({ subagents: ['a', 'b'] })
    expect(step(viewOf(s), s, pulse({}), true, received)).toEqual({ text: '2 subagents', kind: 'subagents', ms: 0 })
  })

  it('guesses it is quiet where tmag heard nothing from it for five minutes and nothing explains it', () => {
    const s = working()
    const quiet = pulse({ last_hook_at: at(7 * 60_000), since: at(9 * 60_000) })
    expect(step(viewOf(s), s, quiet, true, received)).toEqual({ text: 'quiet 7m', kind: 'quiet', ms: 7 * 60_000 })
    expect(step(viewOf(s), s, pulse({ last_hook_at: at(4 * 60_000) }), true, received), 'under five minutes').toBeNull()
    // The watch reported it since the read: a request that opened and closed.
    const heard = working({ last_hook_at: at(-1_000), since: at(-1_000) })
    expect(step(viewOf(heard), heard, quiet, true, received + 2_000), 'heard since the read').toBeNull()
    expect(step(viewOf(s), s, quiet, false, received), 'a computer that does not answer').toBeNull()
    const compacting = working({ kind: 'compacting' })
    expect(step(viewOf(compacting), compacting, quiet, true, received)).toBeNull()
    const unshown = apply(empty, { type: 'snapshot', seq: 1, sessions: [s] })
    expect(step(unshown, s, quiet, true, received), 'no pane shows it').toBeNull()
    // It waits on an agent that owes it a final answer: its silence is that.
    const owing = session('peer', 'working', {
      owes: [
        { id: 'o', to: { agent: 'claude', session: 'w' }, kind: 'final', depth: 1, turn: 'p1', since: at(600_000) },
      ],
    })
    expect(step(viewOf(s, [owing]), s, quiet, true, received)).toBeNull()
  })
})
