import { afterEach, describe, expect, it, vi } from 'vitest'
import { Failure } from './api'
import { Computer, type Hooks } from './computer'
import type { Pane, PlacesDoc, Session, Startable } from './contract'
import {
  beside,
  chosen,
  derive,
  after as ended,
  lastPlace,
  missing,
  offers,
  opening,
  placed,
  settle,
  usual,
  type Who,
} from './start'
import { apply, empty } from './view'

const hooks: Hooks = { saved: () => {}, lost: () => {}, identified: () => {} }
const credential = { id: 'c1', label: 'phone', token: 't' }

// computer is a computer that serves operations, runs sessions, and, once
// it said where agents may start, names these places.
function computer({
  sessions = [],
  panes = [],
  places,
  operations = ['list', 'watch', 'dirs', 'start'],
}: {
  sessions?: (Partial<Session> & Pick<Session, 'id' | 'agent'>)[]
  panes?: Pane[]
  places?: Partial<PlacesDoc['places']>
  operations?: string[]
} = {}) {
  const c = new Computer({ name: '', credential }, hooks)
  c.info.value = { version: '0.9.0', instance: 'i1', operations }
  c.loaded.value = true
  c.view.value = apply(empty, {
    type: 'snapshot',
    seq: 1,
    sessions: sessions.map((s) => ({ state: 'idle' as const, ...s })),
    panes,
  })
  if (places) c.places.value = { value: { recent: [], templates: [], ...places } }
  return c
}

afterEach(() => vi.unstubAllGlobals())

const every = [
  { agent: 'claude', resume: false },
  { agent: 'codex', resume: false },
  { agent: 'pi', resume: false },
  { agent: 'omp', resume: false },
]

describe('offers', () => {
  it('offers the agents the computer says it has, and which resume', () => {
    const c = computer({
      places: {
        agents: [
          { name: 'claude', resume: true },
          { name: 'pi', resume: false },
          { name: 'later', resume: true },
        ],
      },
    })
    expect(offers(c)).toEqual([
      { agent: 'claude', resume: true },
      { agent: 'pi', resume: false },
    ])
    // A tmag that names its agents but not which resume offers no resume.
    const named = computer({ places: { agents: [{ name: 'codex' } as Startable] } })
    expect(offers(named)).toEqual([{ agent: 'codex', resume: false }])
  })

  it('offers every agent, none resuming, where tmag does not say which it has', () => {
    expect(offers(computer({ places: {} }))).toEqual(every)
    expect(offers(computer({ operations: ['list', 'watch', 'start'] }))).toEqual(every)
    const failed = computer()
    failed.places.value = { error: new Failure(0, 'network', 'the computer did not answer') }
    expect(offers(failed)).toEqual(every)
  })

  it('offers none until the computer said where agents may start', () => {
    expect(offers(computer())).toBeUndefined()
  })
})

describe('derive and settle', () => {
  const sessions = [
    { id: 'w1', agent: 'codex', cwd: '/w/web' },
    { id: 'w2', agent: 'codex', cwd: '/w/web/src' },
    { id: 'a1', agent: 'claude', cwd: '/w/api' },
  ]

  it('shows where agents ran last and the agent that runs most there, and keeps them', () => {
    const c = computer({
      sessions,
      places: {
        home: '/w',
        recent: [{ dir: '/w/web', at: '2026-11-30T00:00:00Z' }],
        agents: [
          { name: 'claude', resume: true },
          { name: 'codex', resume: true },
        ],
      },
    })
    const d = derive(c, opening('', undefined))
    expect(d).toMatchObject({ value: '~/web', dir: '/w/web', who: { agent: 'codex' }, pending: false })
    expect(settle(opening('', undefined), d)).toEqual({ typed: '~/web', who: { agent: 'codex' } })
  })

  it('starts no agent the computer does not have', () => {
    const c = computer({ sessions, places: { agents: [{ name: 'claude', resume: true }] } })
    expect(derive(c, opening('', '/w/web')).who).toEqual({ agent: 'claude' })
    expect(derive(computer({ sessions, places: { agents: [] } }), opening('', '/w/web')).who).toBeUndefined()
  })

  it('keeps no agent before the computer said which it has, nor a directory it does not show', () => {
    const linked = derive(computer({ sessions }), opening('', '/w/api'))
    expect(linked).toMatchObject({ value: '/w/api', dir: '/w/api', pending: false })
    expect(linked.who).toBeUndefined()
    expect(settle(opening('', '/w/api'), linked)).toEqual({})
    // Until it said where its agents ran, the directory is not known.
    expect(derive(computer({ sessions }), opening('', undefined)).pending).toBe(true)
    const none = derive(computer({ places: {} }), opening('', undefined))
    expect(none.value).toBe('')
    expect(settle(opening('', undefined), none)).toEqual({})
  })

  it("offers what the computer offers of the agent that runs, by its name or a template's", () => {
    const c = computer({
      places: {
        agents: [
          { name: 'claude', resume: true },
          { name: 'pi', resume: false },
        ],
        templates: [
          { name: 'review', agent: 'claude' },
          { name: 'gone', agent: 'omp', missing: true },
        ],
      },
    })
    const as = (who: Who) => ({ ...opening('', '/w/api'), who })
    expect(derive(c, as({ agent: 'pi' })).offer).toEqual({ agent: 'pi', resume: false })
    // A template tmag says nothing of the resume of, as an older tmag, resumes as its agent does.
    expect(derive(c, as({ template: 'review' })).offer).toEqual({ agent: 'claude', resume: true })
    // Nothing of a template whose program the computer lacks, nor of one it does not name.
    expect(derive(c, as({ template: 'gone' })).offer).toBeUndefined()
    expect(derive(computer({ operations: ['list', 'watch', 'start'] }), as({ template: 'mine' })).offer).toBeUndefined()
  })

  it('offers the resume of a template where tmag says it, whether or not the computer has its agent', () => {
    const c = computer({
      places: {
        agents: [{ name: 'claude', resume: true }],
        templates: [
          { name: 'special', agent: 'pi', resume: true },
          { name: 'plain', agent: 'claude', resume: false },
          { name: 'pi-old', agent: 'pi' },
        ],
      },
    })
    const as = (who: Who) => ({ ...opening('', '/w/api'), who })
    // Its own program resumes, though the PATH has no pi of its own.
    expect(derive(c, as({ template: 'special' })).offer).toEqual({ agent: 'pi', resume: true })
    expect(derive(c, as({ template: 'plain' })).offer).toEqual({ agent: 'claude', resume: false })
    // Where tmag does not say, as its agent does, and an agent the computer does not offer resumes not.
    expect(derive(c, as({ template: 'pi-old' })).offer).toEqual({ agent: 'pi', resume: false })
  })

  it('keeps what the sheet settled, whatever the computer says later', () => {
    const s = { ...opening('', undefined), typed: '/w/api', who: { agent: 'pi' as const } }
    const c = computer({ sessions, places: { recent: [{ dir: '/w/web', at: '' }], agents: [] } })
    expect(derive(c, s)).toMatchObject({ value: '/w/api', who: { agent: 'pi' } })
    expect(settle(s, derive(c, s))).toEqual({})
  })
})

describe('opening', () => {
  it('opens a link that resumes as a sheet that resumes, which the person may change', () => {
    expect(opening('lab', '/w/api', true)).toMatchObject({ at: 'lab', linked: '/w/api', resumes: true, resume: true })
    const plain = opening('lab', '/w/api')
    expect(plain.resume).toBe(false)
    expect('resumes' in plain).toBe(false)
  })
})

describe('worktrees', () => {
  const repo = { top: '/w/api', main: '/w/api', branch: 'main' }
  const places = {
    recent: [
      { dir: '/w/api', at: '2026-11-30T01:00:00Z', repo },
      { dir: '/w/api/web', at: '2026-11-30T00:00:00Z', repo },
      { dir: '/w/notes', at: '2026-11-29T00:00:00Z' },
    ],
    agents: [{ name: 'claude', resume: true }],
  }

  it("names the agents that run in a directory's work tree, panes that show no session yet among them", () => {
    const c = computer({
      sessions: [
        { id: 'a', agent: 'claude', cwd: '/w/api/web' },
        { id: 'b', agent: 'codex', cwd: '/w/notes' },
        { id: 'c', agent: 'pi' },
      ],
      panes: [
        { server: 's', id: '%1', agent: 'omp', cwd: '/w/api' },
        // The pane of a session the view holds is that session's.
        { server: 's', id: '%2', agent: 'claude', cwd: '/w/api/web', session: 'a' },
        { server: 's', id: '%3', cwd: '/w/api' },
      ],
      places,
    })
    expect(beside(c, '/w/api')).toEqual(['claude', 'omp'])
    expect(beside(c, '/w/api/web')).toEqual(['claude', 'omp'])
    // Outside a repository, a directory is its own work tree.
    expect(beside(c, '/w/notes')).toEqual(['codex'])
    expect(beside(c, '/w')).toEqual([])
    expect(beside(c, '~/api')).toEqual([])
  })

  it('starts in a worktree of its own where another agent runs, once the computer said the directory is in a repository', () => {
    const c = computer({ sessions: [{ id: 'a', agent: 'claude', cwd: '/w/api' }], places })
    const busy = derive(c, opening('', '/w/api'))
    expect(busy).toMatchObject({ trees: true, told: true, others: ['claude'], worktree: true })
    expect(settle(opening('', '/w/api'), busy)).toMatchObject({ worktree: true })
    // Below the work tree's top, in the same work tree.
    expect(derive(c, opening('', '/w/api/web'))).toMatchObject({ trees: true, others: ['claude'], worktree: true })
    // A directory in no repository offers none, and one not yet read is kept from nothing.
    const notes = derive(c, opening('', '/w/notes'))
    expect(notes).toMatchObject({ trees: false, told: false, worktree: false })
    expect(settle(opening('', '/w/notes'), notes)).not.toHaveProperty('worktree')
    c.dirOf('/w/notes').value = { value: { path: '/w/notes', dirs: [] } }
    expect(derive(c, opening('', '/w/notes'))).toMatchObject({ told: true, worktree: false })
    expect(settle(opening('', '/w/notes'), derive(c, opening('', '/w/notes')))).toMatchObject({ worktree: false })
    // An older tmag does not say: a worktree is offered, as the person's to name.
    const older = computer({
      sessions: [{ id: 'a', agent: 'claude', cwd: '/w/notes' }],
      operations: ['list', 'watch', 'start'],
    })
    expect(derive(older, opening('', '/w/notes'))).toMatchObject({ trees: true, told: true, worktree: true })
  })

  it('keeps whether it starts in a worktree once shown, and decides it anew in another directory unless the person said', () => {
    const c = computer({ sessions: [{ id: 'a', agent: 'claude', cwd: '/w/api' }], places })
    const shown = { ...opening('', '/w/api'), who: { agent: 'claude' as const }, worktree: true }
    // The agent there ended: the sheet still starts in a worktree.
    c.view.value = apply(empty, { type: 'snapshot', seq: 2, sessions: [] })
    expect(derive(c, shown).worktree).toBe(true)
    expect(settle(shown, derive(c, shown))).toEqual({})
    expect(placed(shown)).toEqual({ who: null, worktree: null })
    expect(placed({ ...shown, chose: true, split: true })).toEqual({})
  })
})

describe('usual', () => {
  const offered = [
    { agent: 'claude' as const, resume: true },
    { agent: 'codex' as const, resume: true },
    { agent: 'pi' as const, resume: true },
  ]

  it('is the agent that runs most in a directory and below it, else on the computer, else the first offered', () => {
    const c = computer({
      sessions: [
        { id: '1', agent: 'pi', cwd: '/w/api/web' },
        { id: '2', agent: 'claude', cwd: '/w/apiary' },
        { id: '3', agent: 'claude', cwd: '/w/web' },
        { id: '4', agent: 'codex', cwd: '/w/web' },
        { id: '5', agent: 'codex', cwd: '/w/docs' },
        { id: '6', agent: 'omp', cwd: '/w/docs' },
        { id: '7', agent: 'omp', cwd: '/w/docs' },
      ],
    })
    expect(usual(c, '/w/api', offered)).toBe('pi')
    expect(usual(c, '/w/docs', offered)).toBe('codex')
    expect(usual(c, '/w/notes', offered)).toBe('claude')
    expect(usual(computer(), '/w/notes', offered.slice(1))).toBe('codex')
    expect(usual(computer(), '/w/notes', [])).toBeUndefined()
  })
})

describe('lastPlace', () => {
  it('is the place the computer names first, else where its latest session runs', () => {
    const sessions = [
      { id: 'old', agent: 'claude', cwd: '/w/old', since: '2026-11-30T00:00:00Z' },
      { id: 'new', agent: 'claude', cwd: '/w/new', since: '2026-11-30T01:00:00Z' },
    ]
    expect(lastPlace(computer({ sessions, places: { recent: [{ dir: '/w/placed', at: '' }] } }))).toBe('/w/placed')
    expect(lastPlace(computer({ sessions }))).toBe('/w/new')
    expect(lastPlace(computer())).toBeUndefined()
  })
})

describe('directories', () => {
  it('reads a typed path as the directory it names', () => {
    expect(chosen('~/w/api/', '/home/me')).toBe('/home/me/w/api')
    expect(chosen('/w/api ')).toBe('/w/api ')
    expect(chosen('/')).toBe('/')
    expect(chosen('w/api')).toBe('w/api')
  })

  it('knows a directory is none only once the computer said so', () => {
    const c = computer()
    expect(missing(c, '/w/nowhere')).toBe(false)
    c.dirOf('/w/nowhere').value = { error: new Failure(422, 'not_found', 'no such directory') }
    c.dirOf('/w/locked').value = { error: new Failure(422, 'error', 'permission denied') }
    expect(missing(c, '/w/nowhere')).toBe(true)
    expect(missing(c, '/w/locked')).toBe(false)
  })
})

describe('after', () => {
  const failure = (status: number, code: string, message: string, more: object = {}) =>
    new Failure(status, code, message, { error: { code, message }, ...more })

  it('opens the pane of an agent that shows no session yet, which keeps its prompt', () => {
    const c = computer()
    const e = failure(504, 'timeout', 'no session yet', { pane: { server: '/tmp/s', id: '%3' } })
    expect(ended(c, e, 'the task')).toEqual({
      text: 'it shows no session yet, and may ask something first.',
      go: { name: 'pane', at: '', pane: '/tmp/s:%3' },
      label: 'Open its pane',
    })
    expect(c.draftOf('/tmp/s:%3').value).toBe('the task')
    expect(ended(undefined, e, 'the task').go).toBeUndefined()
  })

  it('keeps the prompt of a started agent in its message only when tmag refused to give it', () => {
    const c = computer()
    const started = { started: { id: 's1', agent: 'claude' } }
    c.draftOf('s1').value = 'written before'
    const refused = ended(c, failure(409, 'refused:busy', 'it works', started), 'the task')
    expect(refused).toMatchObject({ go: { name: 'session', at: '', id: 's1' }, label: 'Open it' })
    expect(refused.text).toMatch(/^It started, but tmag did not give it your prompt, which waits in its message box: /)
    expect(c.draftOf('s1').value).toBe('written before\n\nthe task')
    const unknown = ended(c, failure(422, 'error', 'delivered, then lost', started), 'another')
    expect(unknown.text).toMatch(/^It started, and whether it got the prompt is unknown/)
    expect(c.draftOf('s1').value).toBe('written before\n\nthe task')
    expect(ended(c, failure(422, 'error', 'it said nothing', started), '').text).toBe(
      'It started. tmag says: it said nothing',
    )
  })

  it("says in tmag's words why it started nothing", () => {
    const lacks = failure(
      400,
      'usage',
      'usage: omp is not on the PATH tmag runs with, the one the window it opens gets',
    )
    expect(ended(computer(), lacks, '')).toEqual({
      text: 'Not started: omp is not on the PATH tmag runs with, the one the window it opens gets',
    })
    // An agent whose window closed at once runs nowhere: no pane, no session to open.
    const closed = 'claude started in %9, and its window closed before it showed a session'
    expect(ended(computer(), failure(422, 'error', closed), 'the task')).toEqual({ text: closed })
  })
})
