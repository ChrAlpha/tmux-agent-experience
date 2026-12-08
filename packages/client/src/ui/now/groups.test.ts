import { describe, expect, it } from 'vitest'
import type { Glyph } from '../../attention'
import type { Session } from '../../contract'
import { byState, byTeam } from './groups'

const session = (id: string, extra: Partial<Session> = {}): Session => ({
  id,
  agent: 'claude',
  state: 'idle',
  capabilities: [],
  requests: [],
  subagents: [],
  owes: [],
  ...extra,
})

const by = (id: string) => ({ started_by: { agent: 'claude', session: id } })
const ids = (rows: { s: Session }[]) => rows.map((e) => e.s.id)

// By state, what does not wait on the person is what works, quiet and
// starting ones too, and what rests, each in the order the list keeps.
describe('byState', () => {
  it('parts what works from what rests, keeping their order', () => {
    const glyphs: Record<string, Glyph> = { a: 'idle', b: 'working', c: 'quiet', d: 'idle', e: 'starting' }
    const rows = Object.keys(glyphs).map((id) => ({ s: session(id) }))
    const { working, idle } = byState(rows, (e) => glyphs[e.s.id] as Glyph)
    expect(ids(working)).toEqual(['b', 'c', 'e'])
    expect(ids(idle)).toEqual(['a', 'd'])
  })
})

// By team, a session leads those it started, across projects, each right
// after its starter in the order the list keeps; the rest are on their own.
describe('byTeam', () => {
  it('threads sessions under their starter, and leaves the rest alone', () => {
    const rows = [
      { s: session('solo') },
      { s: session('kid-2', by('lead')) },
      { s: session('lead') },
      { s: session('grandkid', by('kid-1')) },
      { s: session('kid-1', by('lead')) },
      { s: session('orphan', by('gone')) },
    ]
    const { teams, alone } = byTeam(rows)
    expect(teams.map((t) => t.map((f) => [f.e.s.id, f.inset]))).toEqual([
      [
        ['lead', false],
        ['kid-2', true],
        ['kid-1', true],
        ['grandkid', true],
      ],
    ])
    expect(ids(alone)).toEqual(['solo', 'orphan'])
  })

  it('lists sessions that started one another in a ring as one team', () => {
    const rows = [{ s: session('a', by('b')) }, { s: session('b', by('a')) }]
    const { teams, alone } = byTeam(rows)
    expect(teams.map((t) => t.map((f) => f.e.s.id))).toEqual([['a', 'b']])
    expect(alone).toEqual([])
  })
})
