import { describe, expect, it } from 'vitest'
import type { Session, Turn } from './contract'
import {
  carry,
  course,
  cursor,
  lasted,
  lastWord,
  none,
  paged,
  running,
  shown,
  timeline,
  took,
  updateCount,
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
  it('is the last turn read while the session works or asks in it, or tmag names none', () => {
    const last = turn(9)
    expect(running(session(), last)).toBe(last)
    expect(running(session({ state: 'blocked' }), last)).toBe(last)
    expect(running(session({ turn: undefined }), last)).toBe(last)
    expect(running(session({ turn: 't10' }), last), 'a turn the transcript does not show yet').toBeUndefined()
    expect(running(session({ state: 'idle' }), last)).toBeUndefined()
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

  it('counts the updates a read left out', () => {
    expect(updateCount(turn(1))).toBe(0)
    expect(updateCount(turn(1, { updates: [{ text: 'a' }, { text: 'b' }], earlier_updates: 5 }))).toBe(7)
  })

  it('says how long it took and how many updates it wrote, the parts tmag says', () => {
    const times = { since: '2026-12-09T10:00:00Z', until: '2026-12-09T10:23:30Z' }
    const updates = [{ text: 'a' }, { text: 'b' }]
    expect(course(turn(1, { ...times, updates, earlier_updates: 5 }))).toEqual(['23m', '7 updates'])
    expect(course(turn(1, { updates: [{ text: 'a' }] }))).toEqual(['1 update'])
    expect(course(turn(1, times))).toEqual(['23m'])
    expect(course(turn(1))).toEqual([])
  })
})

describe('timeline', () => {
  const u = (n: number) => ({ text: `update ${n}`, at: `2026-12-09T10:${String(n).padStart(2, '0')}:00Z` })
  const us = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => u(from + i))

  it('is what a read of the turns gave, and how many before them it left out', () => {
    expect(timeline(turn(1, { updates: us(6, 25), earlier_updates: 5 }))).toEqual({ updates: us(6, 25), missing: 5 })
    expect(timeline(turn(1))).toEqual({ updates: [], missing: 0 })
  })

  it('is all of them once the turn was read whole', () => {
    expect(timeline(turn(1, { updates: us(6, 25), earlier_updates: 5 }), us(1, 25))).toEqual({
      updates: us(1, 25),
      missing: 0,
    })
  })

  it('follows a turn that runs with what it wrote since it was read whole', () => {
    const t = turn(1, { reply: '', updates: us(9, 28), earlier_updates: 8 })
    expect(timeline(t, us(1, 26))).toEqual({ updates: us(1, 28), missing: 0 })
    // A read whole later than the read of the turns has all it has.
    expect(timeline(t, us(1, 30))).toEqual({ updates: us(1, 30), missing: 0 })
  })

  it('asks for the turn whole again where it wrote more since than a read of the turns gives', () => {
    const t = turn(1, { reply: '', updates: us(31, 50), earlier_updates: 30 })
    expect(timeline(t, us(1, 25))).toEqual({ updates: us(31, 50), missing: 30 })
  })
})
