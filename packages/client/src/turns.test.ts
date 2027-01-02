import { describe, expect, it } from 'vitest'
import type { Session, Turn } from './contract'
import {
  among,
  carry,
  cursor,
  filled,
  type Held,
  held,
  lasted,
  lastWord,
  merged,
  none,
  paged,
  running,
  shown,
  took,
} from './turns'

// turn is a turn by its number, as a read gives it.
const turn = (n: number, more: Partial<Turn> = {}): Turn => ({
  id: `t${n}`,
  prompts: [{ text: `ask ${n}` }],
  reply: `answer ${n}`,
  ...more,
})

// turns are the turns from one number to another, both in.
const turns = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => turn(from + i))

const ids = (ts: readonly Turn[]) => ts.map((t) => t.id)

const session = (more: Partial<Session> = {}): Session => ({
  id: 's1',
  agent: 'claude',
  state: 'working',
  turn: 't9',
  capabilities: [],
  requests: [],
  subagents: [],
  owes: [],
  ...more,
})

describe('carry', () => {
  it('shows nothing before the first read of the turns, and what it said of those before', () => {
    expect(carry(none, undefined, turns(1, 20), true)).toEqual({ turns: [], more: true })
    expect(carry(none, undefined, turns(1, 3), false)).toEqual({ turns: [], more: false })
  })

  it('keeps the turns that leave the last read before it, in order, after those read before them', () => {
    const one = carry(none, undefined, turns(2, 21), true)
    const two = carry(one, turns(2, 21), turns(4, 23), true)
    expect(ids(two.turns)).toEqual(['t2', 't3'])
    expect(ids(shown(two, turns(4, 23)))).toEqual(ids(turns(2, 23)))
    // What the first read said of the turns before t2 stays what shows before them.
    expect(two.more).toBe(true)
    const paged1 = paged(two, turns(4, 23), 't2', { turns: [turn(1)], earlier: false })
    const three = carry(paged1, turns(4, 23), turns(5, 24), true)
    expect(ids(shown(three, turns(5, 24)))).toEqual(ids(turns(1, 24)))
    expect(three.more).toBe(false)
  })

  it('says what the first read that left turns before said of those before them', () => {
    const one = carry(none, undefined, turns(1, 20), false)
    const two = carry(one, turns(1, 20), turns(2, 21), true)
    // t1 was the first turn: t2's read says there is one before it, which shows.
    expect(ids(two.turns)).toEqual(['t1'])
    expect(two.more).toBe(false)
    expect(cursor(two, turns(2, 21))).toBeUndefined()
  })

  it('lets what showed before go where a read does not follow on from the one before', () => {
    const before = paged(carry(none, undefined, turns(21, 40), true), turns(21, 40), 't21', {
      turns: turns(1, 20),
      earlier: false,
    })
    // More turns than a read gives went by between two reads: what showed
    // before would leave a gap.
    const after = carry(before, turns(21, 40), turns(45, 64), true)
    expect(after).toEqual({ turns: [], more: true })
    expect(ids(shown(after, turns(45, 64)))).toEqual(ids(turns(45, 64)))
    expect(carry(before, turns(21, 40), [], false)).toEqual({ turns: [], more: false })
  })

  it('says nothing of the turns before where tmag does not say', () => {
    const one = carry(none, undefined, turns(1, 20))
    expect(one).toEqual({ turns: [] })
    expect(cursor(one, turns(1, 20))).toBeUndefined()
    const two = carry(one, turns(1, 20), turns(2, 21))
    expect(two).toEqual({ turns: [turn(1)] })
    expect(cursor(two, turns(2, 21))).toBeUndefined()
  })
})

describe('paged', () => {
  it('shows a page before the first turn shown, and reads the next before its first', () => {
    const last = turns(41, 60)
    const one = carry(none, undefined, last, true)
    expect(cursor(one, last)).toBe('t41')
    const two = paged(one, last, 't41', { turns: turns(21, 40), earlier: true })
    expect(ids(shown(two, last))).toEqual(ids(turns(21, 60)))
    expect(cursor(two, last)).toBe('t21')
    const three = paged(two, last, 't21', { turns: turns(1, 20), earlier: false })
    expect(ids(shown(three, last))).toEqual(ids(turns(1, 60)))
    // At the first turn, there is none to read before it.
    expect(cursor(three, last)).toBeUndefined()
  })

  it('shows nothing of a page read before a turn that no longer shows first', () => {
    const last = turns(41, 60)
    const one = carry(none, undefined, last, true)
    const moved = carry(one, last, turns(70, 89), true)
    expect(paged(moved, turns(70, 89), 't41', { turns: turns(21, 40), earlier: true })).toBe(moved)
  })

  it('takes a page that does not say whether there are more as the last', () => {
    const last = turns(21, 40)
    const one = carry(none, undefined, last, true)
    expect(cursor(paged(one, last, 't21', { turns: turns(1, 20) }), last)).toBeUndefined()
  })

  it('reads no page before a turn without an id', () => {
    expect(cursor({ turns: [], more: true }, [{ ...turn(1), id: '' }])).toBeUndefined()
    expect(cursor({ turns: [], more: true }, [])).toBeUndefined()
  })
})

describe('running', () => {
  it('is the last turn read while the session works or asks in it, or tmag names none, until it ends', () => {
    const last = turn(9)
    expect(running(session(), last)).toBe(last)
    expect(running(session({ state: 'blocked' }), last)).toBe(last)
    expect(running(session({ turn: undefined }), last)).toBe(last)
    expect(running(session({ turn: 't10' }), last), 'a turn the transcript does not show yet').toBeUndefined()
    expect(running(session({ state: 'idle' }), last)).toBeUndefined()
    expect(running(session({ kind: 'background' }), last), 'it ended, background tasks running on').toBeUndefined()
    expect(running(undefined, last)).toBeUndefined()
    expect(running(session(), null)).toBeUndefined()
  })
})

describe('lastWord', () => {
  it("is the latest update of a working session's turn, and nothing else", () => {
    const updates = [{ text: 'Reading the parser.' }, { text: 'Found it: the last line.', at: '2026-12-09T10:02:00Z' }]
    const last = turn(9, { reply: '', updates })
    expect(lastWord(session(), last)).toEqual(updates[1])
    expect(lastWord(session({ state: 'blocked' }), last), 'what it asks says more').toBeUndefined()
    expect(lastWord(session({ turn: 't10' }), last), "another turn's").toBeUndefined()
    expect(lastWord(session({ kind: 'background' }), last), 'a turn that ended says its reply').toBeUndefined()
    expect(lastWord(session(), turn(9))).toBeUndefined()
    expect(lastWord(session(), turn(9, { updates: [] }))).toBeUndefined()
  })
})

describe('a turn that ended', () => {
  it('took from its first line to its last, where tmag says both', () => {
    expect(took(turn(1, { since: '2026-12-09T10:00:00Z', until: '2026-12-09T10:23:30Z' }))).toBe(1_410_000)
    expect(took(turn(1, { since: '2026-12-09T10:00:00Z' }))).toBeUndefined()
    expect(took(turn(1, { since: 'then', until: '2026-12-09T10:00:00Z' }))).toBeUndefined()
    expect(took(turn(1, { since: '2026-12-09T10:00:01Z', until: '2026-12-09T10:00:00Z' }))).toBeUndefined()
  })

  it('says how long in its largest units', () => {
    expect(lasted(0)).toBe('0s')
    expect(lasted(59_999)).toBe('59s')
    expect(lasted(60_000)).toBe('1m')
    expect(lasted(23 * 60_000 + 30_000)).toBe('23m')
    expect(lasted(60 * 60_000)).toBe('1h')
    expect(lasted(125 * 60_000)).toBe('2h 5m')
  })

  it('keeps the updates a later read of the turns leaves out', () => {
    const wrote = (...texts: string[]) => texts.map((text) => ({ text }))
    const texts = (h: Held) => h.updates.map((u) => u.text)
    const first = merged(undefined, held(turn(1, { updates: wrote('a', 'b', 'c') })))
    expect(first).toEqual({ from: 0, updates: wrote('a', 'b', 'c') })
    // The next read leaves the first two out, and gives one more.
    const next = merged(first, held(turn(1, { updates: wrote('c', 'd'), earlier_updates: 2 })))
    expect([next.from, texts(next)]).toEqual([0, ['a', 'b', 'c', 'd']])
    // One that does not follow on from what it held is all it holds.
    const gap = merged(first, held(turn(1, { updates: wrote('y', 'z'), earlier_updates: 7 })))
    expect([gap.from, texts(gap)]).toEqual([7, ['y', 'z']])
    // What it wrote last goes once it is the reply.
    expect(texts(merged(first, held(turn(1, { updates: wrote('a', 'b'), reply: 'c' }))))).toEqual(['a', 'b'])
  })

  it('fills in from the turn read whole the updates left out and cut, and no others', () => {
    const wrote = (...texts: string[]) => texts.map((text) => ({ text }))
    const whole = (...texts: string[]) => held(turn(1, { updates: wrote(...texts) }))
    const given = held(turn(1, { updates: [{ text: 'lon…', cut: true }, { text: 'c' }], earlier_updates: 1 }))
    expect(filled(given, undefined)).toEqual(given)
    expect(filled(given, whole('a', 'long'))).toEqual({ from: 0, updates: wrote('a', 'long', 'c') })
    // What it wrote after that read of the turns is for the next one to give.
    expect(filled(given, whole('a', 'long', 'c', 'd'))).toEqual({ from: 0, updates: wrote('a', 'long', 'c') })
    // Once its agent adds to a text, a later whole read gives it longer.
    expect(filled(given, whole('a', 'longer'))).toEqual({ from: 0, updates: wrote('a', 'longer', 'c') })
    // One read before what the turns give now has nothing that leads up to it.
    const later = held(turn(1, { updates: wrote('y', 'z'), earlier_updates: 7 }))
    expect(filled(later, whole('a', 'long'))).toEqual(later)
  })

  it('sets what came into a turn where it came among what its agent wrote', () => {
    const at = (key: string, m?: number) => ({
      key,
      ...(m === undefined ? {} : { at: new Date(m * 60_000).toISOString() }),
    })
    const order = (...of: [{ key: string; at?: string }[], { key: string; at?: string }[]]) =>
      among(...of).map((x) => x.key)
    const texts = [at('a', 1), at('b', 5), at('c', 9)]
    expect(order(texts, [])).toEqual(['a', 'b', 'c'])
    expect(order(texts, [at('sending'), at('allowed', 7), at('asked', 3)])).toEqual([
      'a',
      'asked',
      'b',
      'allowed',
      'c',
      'sending',
    ])
    // What the agent wrote keeps its order, and with no time has nothing set before it.
    expect(order([at('a'), at('b')], [at('asked', 3)])).toEqual(['a', 'b', 'asked'])
  })
})
