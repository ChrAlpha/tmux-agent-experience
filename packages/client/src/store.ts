// What the page knows across the computers it works with, as signals the
// screens read: the computers, the route and the way back, the inbox of
// their sessions (what waits on the person, each project's sessions, and
// the places agents left), and the clock. Each computer keeps what it knows
// of itself (computer.ts); the page keeps the computers, with their
// credentials, in this browser's storage.

import { batch, computed, effect, signal } from '@preact/signals'
import * as api from './api'
import {
  type Counts,
  count,
  type Followed,
  follow,
  type Glyph,
  glyphOf,
  iconOf,
  left,
  type Need,
  needs,
  onward,
  treeOf,
  triage,
} from './attention'
import { Computer, type Hooks, type Saved } from './computer'
import type { InfoDoc, Pane, Place, Session } from './contract'
import { type Where, where } from './places'
import { hash, parse, type Route } from './route'
import { agentName, label, step, windowLabel } from './view'

const stored = 'tmag.computers'

// saved is what the page keeps of its computers. A page that kept one
// credential, before it worked with several computers, kept it for the one
// that serves it.
function saved(): Saved[] {
  try {
    const one = JSON.parse(localStorage.getItem('tmag.credential') ?? 'null') as Saved['credential'] | null
    if (one && typeof one.token === 'string' && !localStorage.getItem(stored)) {
      localStorage.setItem(stored, JSON.stringify([{ name: '', credential: one }]))
    }
    localStorage.removeItem('tmag.credential')
    const all = JSON.parse(localStorage.getItem(stored) ?? '[]') as Saved[]
    return Array.isArray(all)
      ? all.filter((c) => typeof c?.name === 'string' && typeof c.credential?.token === 'string')
      : []
  } catch {
    return []
  }
}

const keep = () => localStorage.setItem(stored, JSON.stringify(computers.value.map((c) => c.saved())))

// twin is another computer the page works with that is this instance.
const twin = (c: Computer, instance = c.instance) =>
  computers.value.find((x) => x !== c && !!instance && x.instance === instance)

const twice = (c: Computer, same: Computer, manages: boolean) =>
  manages
    ? `That is ${title(same)}, which the page already works with. If its devices under Computers still list the credential just made, ${c.credential.id}, revoke it there.`
    : `That is ${title(same)}, which the page already works with. On it, revoke the credential just made: tmag auth revoke ${c.credential.id}`

/** What became of a computer added at an address of one the page already works with. */
export class Twin extends Error {}

// dropTwin forgets a computer that is another address of one the page works
// with, at once, so that the page holds its credential no more, then revokes
// that credential there, where the instance serves its credentials, as info
// says, and says what became of it. One it could not revoke admits nobody,
// since no one holds its token, and shows among the devices of the computer
// the page kept, where the person revokes it.
async function dropTwin(c: Computer, same: Computer, info: InfoDoc | null | undefined): Promise<string> {
  forget(c)
  const manages = !!info?.operations?.includes('credentials')
  const revoked =
    manages &&
    (await c.revoke(c.credential.id).then(
      () => true,
      () => false,
    ))
  return revoked ? `That is ${title(same)}, which the page already works with.` : twice(c, same, manages)
}

const hooks: Hooks = {
  saved: () => keep(),
  // A computer that no longer accepts this device is forgotten, and pairing
  // it again is what brings it back.
  lost: (c, why) => forget(c, { text: `The computer${c.name ? ` ${c.name}` : ''} ${why}`, pair: true }),
  // A computer that says it is one the page already works with, at another
  // address, is forgotten: the one added last, whose credential is revoked
  // where the instance, as it said just now, serves its credentials. What
  // the page showed at that address it shows at the other.
  identified: (c) => {
    const same = computers.value.includes(c) && twin(c)
    if (!same) return
    const later = computers.value.indexOf(c) > computers.value.indexOf(same) ? c : same
    const kept = later === c ? same : c
    aliases.set(later.name, kept.name)
    const r = route.value
    const moved = 'at' in r && r.at === later.name ? { ...r, at: kept.name } : undefined
    let dropped: Promise<string> | undefined
    batch(() => {
      // The route moves with the computer, so that no screen shows the
      // forgotten address in between; what the person wrote is the
      // instance's, at either address.
      if (moved) route.value = moved
      dropped = dropTwin(later, kept, c.info.value)
    })
    if (moved) go(moved, { replace: true })
    void dropped?.then((why) => {
      notice.value = { text: why, pair: false }
    })
  },
}

const made = (s: Saved) => new Computer(s, hooks)

/** The addresses the page forgot as another of a computer it kept, by the address it kept. */
export const aliases = new Map<string, string>()

// kept is the address the page keeps of one it may have forgotten as an alias.
export function kept(name: string): string {
  let at = name
  const seen = new Set<string>()
  while (aliases.has(at) && !seen.has(at)) {
    seen.add(at)
    at = aliases.get(at) as string
  }
  return at
}

/** The computers the page works with, in the order they were paired. */
export const computers = signal<readonly Computer[]>(saved().map(made))
/** Why the page forgot a computer, and whether pairing it again is what to do. */
export interface Forgotten {
  text: string
  pair: boolean
}

/** Why the page forgot a computer, if it did. */
export const notice = signal<Forgotten | null>(null)
/**
 * What became of a start the person left before it ended, and where to see
 * it, on the computer instance it started on, at whichever address the page
 * keeps of it.
 */
export const later = signal<{ text: string; go?: Route; of?: Computer; instance?: string; label?: string } | null>(null)

// title names a computer: by the name it is proxied at, or the one that
// serves the page by the first label of its host.
export const title = (c: Computer) => c.name || location.hostname.split('.')[0] || 'this computer'

/** The instance a computer said it is, as it last said. */
export const instanceOf = (c: Computer) => (c.info.value ? c.info.value.instance : c.instance)

// holding is the computer the page works with that a computer was, as the
// instance it was then: itself while it is still that instance, else that
// instance at whichever address the page keeps of it; none for a computer
// that named no instance once the page let it go.
export function holding(instance: string | undefined, c: Computer): Computer | undefined {
  if (computers.value.includes(c) && instanceOf(c) === instance) return c
  return instance ? computers.value.find((x) => instanceOf(x) === instance) : undefined
}

/** The computer a route names, if the page works with one by that name. */
export const named = (name: string) => computers.value.find((c) => c.name === name)

export const route = signal<Route>(parse(location.hash))

/** Where a link to a computer the page does not work with went: it goes on there once the page does. */
export const linked = signal<{ hash: string; name: string } | null>(null)

// Each entry the page makes in the browser's history carries how many of
// its entries come before it, and the address of the one before, so that
// the page's back returns to the entry the person came from, as the
// browser's own back and a swipe do, and goes up to their sessions from a
// page they opened from a link.
interface Mark {
  depth: number
  from?: string
}
const markOf = (state: unknown): Mark | undefined => {
  const m = state as Partial<Mark> | null
  return typeof m?.depth === 'number'
    ? { depth: m.depth, ...(typeof m.from === 'string' ? { from: m.from } : {}) }
    : undefined
}
const here = () => location.hash || '#/'
let mark: Mark = markOf(history.state) ?? { depth: 0 }
let address = here()
let replacing = false
let upNext = false
const stamp = () => history.replaceState({ ...(history.state ?? {}), ...mark }, '')

/**
 * Which way the person went last: on to a new entry, back to one before, in
 * place of the one that showed, or up to what waits next while they review
 * what waits.
 */
export const going = signal<'forward' | 'back' | 'none' | 'up'>('none')

/**
 * Whether the person reviews what waits on them, one session after another,
 * as tmag jump goes to them: from the list's Review, or n. It lasts while
 * the page shows a session.
 */
export const reviewing = signal(false)

// arrived follows the person to the entry the browser shows now.
function arrived() {
  const known = markOf(history.state)
  const was = mark.depth
  if (known) {
    mark = known
    going.value = mark.depth < was ? 'back' : mark.depth > was ? 'forward' : 'none'
  } else {
    // An entry in place of another keeps what came before that one.
    if (!replacing) mark = { depth: mark.depth + 1, from: address }
    going.value = upNext ? 'up' : replacing ? 'none' : 'forward'
    upNext = false
    stamp()
  }
  replacing = false
  address = here()
  const r = parse(location.hash)
  if (r.name !== 'session') reviewing.value = false
  route.value = r
}

// go shows a route: in an entry of its own, or in place of the one that
// shows, which back then skips; in place of one whose entry before shows
// the same, by going back to that one. Up is in place of the one that
// shows, on to what waits next.
export function go(r: Route, { replace = false, up = false } = {}) {
  const to = hash(r)
  if (to === here()) return
  if (up) {
    replacing = true
    location.replace(to)
    upNext = true
    return
  }
  if (replace && mark.depth > 0 && mark.from === to) history.back()
  else if (!replace) location.hash = to
  else {
    replacing = true
    location.replace(to)
  }
}

// back returns to where the person came from, or to their sessions.
export function back() {
  if (mark.depth > 0) history.back()
  else go({ name: 'inbox' }, { replace: true })
}

// tabKept is a draft this tab keeps under key while it holds something.
function tabKept(key: string) {
  const held = signal(sessionStorage.getItem(key) ?? '')
  effect(() => {
    if (held.value) sessionStorage.setItem(key, held.value)
    else sessionStorage.removeItem(key)
  })
  return held
}

/** The first prompt the person is writing for an agent they are about to start. */
export const startText = tabKept('tmag.draft.start')
/** How many times the person wrote in the first prompt: a start clears only the one it took. */
export const startEdits = signal(0)

/** The time "ago" counts from, a little behind. */
export const now = signal(Date.now())

/** A session, with the computer it runs on. */
export interface Entry {
  c: Computer
  s: Session
}

/** Every computer's sessions. */
export const entries = computed<Entry[]>(() =>
  computers.value.flatMap((c) => [...c.view.value.sessions.values()].map((s) => ({ c, s }))),
)

/** Why a session waits on the person, if it does (attention.ts). */
export const need = ({ c, s }: Entry): Need | null => needs(s, c.seen.value)

/** What waits on the person, across computers, in the order tmag jump goes to it. */
export const waits = computed<Entry[]>(() => triage(entries.value.filter((e) => need(e))))

/** How many sessions wait on the person. */
export const waiting = computed(() => waits.value.length)

// glyph is how the page draws a session: by why it waits on the person,
// else its state, quiet where the page guesses so (attention.ts).
export const glyph = (e: Entry): Glyph =>
  glyphOf(
    e.s,
    need(e),
    e.s.state === 'working' &&
      step(e.c.view.value, e.s, e.c.pulse.value.value, e.c.live.value, now.value)?.kind === 'quiet',
  )

/** How many sessions the page draws with each glyph that counts, panes of agents that show no session yet as starting. */
export const counts = computed<Counts>(() =>
  count([...entries.value.map(glyph), ...bare.value.map((): Glyph => 'starting')]),
)

// nextAfter is the session that waits on the person after this one, in the
// order the inbox shows them, from the first again after the last; the
// first, from one that does not wait.
export const nextAfter = (c: Computer, id: string): Entry | undefined => onward(waits.value, c, id)

/** A pane of a computer whose agent shows no session yet. */
export interface Bare {
  c: Computer
  p: Pane
}

/**
 * The panes whose agents show no session yet, of every computer: one tmag
 * started that asks something before it shows one, as a trust dialog or a
 * picker of conversations, or one without tmag's hooks.
 */
export const bare = computed<Bare[]>(() =>
  computers.value.flatMap((c) => c.view.value.panes.flatMap((p) => (p.agent && !p.session ? [{ c, p }] : []))),
)

/** Where a pane runs, as its session will: in the repository its computer said its directory is in. */
export const paneWhere = ({ c, p }: Bare): Where | undefined => (p.cwd ? where(p.cwd, c.repoAt(p.cwd)) : undefined)

// whereIs says where a session runs, in the repository its computer said
// its directory is in.
export const whereIs = ({ c, s }: Entry): Where | undefined => (s.cwd ? where(s.cwd, c.repoAt(s.cwd)) : undefined)

// saidBy is what a place already says of what runs there: its project's
// name, its branch and its directory's name.
const saidBy = (w: Where | undefined, dir: string | undefined) => [w?.name, w?.branch, dir?.split('/').pop()]

// labelOf is the name the person or a start gave the window that shows a
// session, where it says more than its place does.
export const labelOf = (e: Entry) => label(e.c.view.value, e.s, saidBy(whereIs(e), e.s.cwd))

// paneLabel is the name the person or a start gave a pane's window, where it
// says more than its place does.
export const paneLabel = (b: Bare) => windowLabel(b.p, saidBy(paneWhere(b), b.p.cwd))

// called names another session of computer c in what is said of it from
// here: by its window's label; else, in the same project, by its branch
// where that differs, or its agent where that does, or else its id; else
// by its project, or its id; "an agent" when the page shows it not.
export function called(c: Computer, other: Session | undefined, here?: Session): string {
  if (!other) return 'an agent'
  const w = whereIs({ c, s: other })
  const name = labelOf({ c, s: other })
  if (name) return name
  const h = here && whereIs({ c, s: here })
  if (w && h && w.root === h.root) {
    if (w.branch && w.branch !== h.branch) return w.branch
    return other.agent !== here?.agent ? agentName(other.agent) : other.id.slice(0, 8)
  }
  return w?.name ?? other.id.slice(0, 8)
}

/**
 * A project of a computer: the sessions that run in it and do not wait on
 * the person, each after the one that started it; those that wait, which
 * the inbox lists first; and the panes whose agents show no session yet.
 */
export interface Project {
  key: string
  c: Computer
  where: Where
  rows: Followed<Entry>[]
  waits: Entry[]
  panes: Bare[]
}

// byName orders names as a person reads a list of them: numbers by their
// value, case aside.
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare

/**
 * The projects sessions and agents run in, each computer's in the order the
 * page works with them, by name; in each, its sessions that do not wait on
 * the person, those a session among them started right after it, then its
 * panes, by agent and where they run: they keep their places whatever the
 * agents do, which their edges and words say. A project all of whose
 * sessions wait on the person, with no pane either, has nothing to list
 * below them, which say where they run.
 */
export const projects = computed<Project[]>(() => {
  const by = new Map<string, Project>()
  const into = (c: Computer, w: Where | undefined, alone: string) => {
    const at = w ?? { root: '', name: alone.slice(0, 8), worktree: false, sub: '' }
    const key = `${c.name}\u0000${at.root || alone}`
    const p = by.get(key) ?? {
      key,
      c,
      where: { ...at, branch: undefined, worktree: false, sub: '' },
      rows: [],
      waits: [],
      panes: [],
    }
    by.set(key, p)
    return p
  }
  const waiting = new Set(waits.value)
  const listed = new Map<Project, Entry[]>()
  for (const e of entries.value) {
    const p = into(e.c, whereIs(e), e.s.id)
    if (waiting.has(e)) p.waits.push(e)
    else listed.set(p, [...(listed.get(p) ?? []), e])
  }
  for (const b of bare.value) into(b.c, paneWhere(b), b.p.id).panes.push(b)
  // A row is called by its agent, then where in its project it runs; names
  // are ordered by their first part, then the next.
  const called = (e: Entry) => {
    const w = whereIs(e)
    return [labelOf(e) || agentName(e.s.agent), w?.branch ?? '', w?.sub ?? '', e.s.id]
  }
  const order = (a: string[], b: string[]) => a.reduce((n, x, i) => n || byName(x, b[i] ?? ''), 0)
  const all = [...by.values()]
  for (const p of all) {
    p.rows = follow(listed.get(p) ?? [], (a, b) => order(called(a), called(b)))
    p.panes.sort((a, b) => order([agentName(a.p.agent ?? ''), a.p.id], [agentName(b.p.agent ?? ''), b.p.id]))
  }
  const paired = computers.value
  return all
    .filter((p) => p.rows.length || p.panes.length)
    .sort((a, b) => paired.indexOf(a.c) - paired.indexOf(b.c) || order([a.where.name, a.key], [b.where.name, b.key]))
})

/** A place agents ran in lately that none runs in now, on a computer that starts agents there. */
export interface Left {
  c: Computer
  place: Place
  w: Where
}

/**
 * The places agents ran in lately that none runs in now, one per work tree,
 * each computer's latest first: a worktree an agent left in a repository
 * whose other work trees are busy too.
 */
export const recent = computed<Left[]>(() =>
  computers.value.flatMap((c) => {
    if (!c.can('start')) return []
    const v = c.view.value
    const dirs = [...[...v.sessions.values()].map((s) => s.cwd), ...v.panes.map((p) => (p.agent ? p.cwd : undefined))]
    const occupied = new Set(dirs.flatMap((dir) => (dir ? [treeOf({ dir, repo: c.repoAt(dir) })] : [])))
    return left(c.places.value.value?.recent ?? [], occupied).map((place) => ({
      c,
      place,
      w: where(place.dir, place.repo),
    }))
  }),
)

// add pairs the page with a computer, by the code `tmag auth pair` printed
// there, at the name it is proxied at ('' for the one that serves the page).
// The credential is kept at once: the code is spent. The computer then shows
// nothing until it said which instance it is; one the page already works
// with, at another name, is not added twice, and the credential just made is
// revoked there where it serves its credentials, else the person's to revoke.
export async function add(name: string, code: string): Promise<Computer> {
  if (named(name)) throw new Error(`The page already works with ${name || 'this address'}.`)
  const base = name ? `/${name}` : ''
  const credential = await api.pair(base, code)
  const c = made({ name, credential })
  // The name is a computer's again, no other one's alias.
  aliases.delete(name)
  batch(() => {
    notice.value = null
    computers.value = [...computers.value, c]
  })
  keep()
  const info = await c.ask(AbortSignal.timeout(5_000))
  const same = info && twin(c, info.instance)
  if (same) throw new Twin(await dropTwin(c, same, info))
  if (info) c.learn(info)
  void c.connect()
  return c
}

// forget drops a computer, and with it all the page read from it.
export function forget(c: Computer, why: Forgotten | null = null) {
  c.forget()
  batch(() => {
    computers.value = computers.value.filter((x) => x !== c)
    notice.value = why
  })
  keep()
}

// wake resumes every watch when the page shows again.
function wake() {
  if (document.hidden) return
  now.value = Date.now()
  for (const c of computers.value) c.wake()
}

// start follows the route, the watches and the clock while the page is open.
export function start() {
  stamp()
  addEventListener('hashchange', arrived)
  document.addEventListener('visibilitychange', wake)
  addEventListener('online', wake)
  setInterval(() => {
    if (!document.hidden) now.value = Date.now()
  }, 15_000)
  // The window's title counts what waits on the person, and its icon says
  // whether something asks, as a tab or a window beside others shows them.
  const icon = document.querySelector<HTMLLinkElement>('link[rel=icon]')
  effect(() => {
    document.title = `${waiting.value ? `(${waiting.value}) ` : ''}tmag`
    const href = iconOf(waits.value)
    if (icon && icon.getAttribute('href') !== href) icon.setAttribute('href', href)
  })
  for (const c of computers.value) void c.connect()
}
