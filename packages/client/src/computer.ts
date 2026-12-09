// A computer the page works with: its credential, the view its watch keeps
// current, what its sessions run while one works, what a session of it
// shows (its turns, its screen, its requests, its directory's changes since
// the base they are compared with), where its agents may start (the places
// its sessions ran in, with their repositories, what a place left holds,
// and so its changes since their base, and its directories) and the devices
// it admits, read when shown, what the
// page sent it until its turns show it, and what the person has seen of it.
// Of all that, the page keeps only the credential and what was seen, in this
// browser's storage.

import { batch, computed, effect, type Signal, signal } from '@preact/signals'
import * as api from './api'
import {
  type Action,
  type ChangesDoc,
  type Credential,
  type Device,
  type DevicesDoc,
  type DirDoc,
  type InfoDoc,
  type InvitationDoc,
  type KeysDoc,
  keyNames,
  minimum,
  older,
  type PatchDoc,
  type PlacesDoc,
  type ReplyDoc,
  type Repo,
  type RequestDoc,
  type RevokedDoc,
  type RunsDoc,
  type ScreenDoc,
  type Turn,
  type TurnsDoc,
} from './contract'
import { type Comment, isComment, lines, prompt, trusted } from './patch'
import { carry, cursor, type Earlier, none, paged } from './turns'
import {
  apply,
  empty,
  ended,
  find,
  firstSeen,
  follows,
  kept,
  lags,
  look,
  type Pulse,
  type Seen,
  type Sent,
  told,
  unread,
  type View,
} from './view'

/**
 * The sessions a prompt or an interrupt is on its way to, by the instance
 * they are of, whichever screen and whichever address of it sent it.
 */
const sending = signal<ReadonlySet<string>>(new Set())

/** What a place agents left changed, read for the time an agent last ran there. */
export interface LeftChanges {
  at: string
  changes: ChangesDoc['changes']
}

/** A computer as the page keeps it. */
export interface Saved {
  /** '' for the computer that serves the page; else where it is proxied. */
  name: string
  credential: Credential
  /** Its instance, once the page read it. */
  instance?: string
}

/** What a read gave, or why it failed; a failed read keeps what came before. */
export interface Read<T> {
  value?: T
  error?: Error
  /** When the read that gave value began, as Computer.begun counts. */
  began?: number
}

/**
 * The base a session's changes are compared with: a ref the person named,
 * or one the page found.
 */
interface Compared {
  ref: string
  named: boolean
}

/**
 * Where changes are read: a session's directory, by the session's id, or
 * the work tree of a place agents left, by its directory.
 */
export type Where = string | { dir: string }

// keyOf names where changes are read, a place apart from every session.
const keyOf = (w: Where) => (typeof w === 'string' ? w : `\u0000${w.dir}`)
const paramsOf = (w: Where): Record<string, string> => (typeof w === 'string' ? { target: w } : { dir: w.dir })

// due says whether what a place agents left changed is to be read for the
// time tmag names a session last ran there, after the read for the time
// last: once for each such time, and again after a read that failed, but
// for one a tmag that reads no directory but a session's refused as asked
// wrongly, as it refuses each time alike.
const due = (last: string | undefined, at: string, failed: Error | undefined) =>
  last !== at || (!!failed && !(failed instanceof api.Failure && failed.status === 400))

/** A base the person asked for that the list does not show yet, or why it was refused. */
export interface Asked {
  ref: string
  error?: Error
}

// The refs the page compares changes with until the person names one: the
// first of them that names a commit. A repository whose HEAD names none yet
// is compared with HEAD's work tree, as before bases.
const tried = ['main', 'master', 'HEAD']

const noBase = (e: unknown) => e instanceof api.Failure && e.code === 'no_base'

/** How many of a session's last turns the page reads. */
export const lastTurns = 20

/** How often the page reads what a computer's sessions run, while one works: the lists' clock. */
export const beat = 15_000

/** The most keys one keys action types, as tmag bounds them. */
const maxKeys = 32

/** How long keys may take to be typed, and their screen read again, for keys pressed meanwhile to follow them. */
const following = 1_500

/** What the store does as a computer learns of itself. */
export interface Hooks {
  /** What the page keeps of it changed. */
  saved(c: Computer): void
  /** It no longer accepts this device. */
  lost(c: Computer, why: string): void
  /** It said which instance it is, which no other computer may be. */
  identified(c: Computer): void
}

/**
 * The line over a target's keys: what the person has not sent yet, whether
 * keys are on their way, how many reads had begun once they arrived or
 * might have, and the keys pressed meanwhile, which follow them. They last
 * as long as each other, so that a screen shown again neither offers a line
 * already on its way nor types on a read older than the keys.
 */
export interface KeyLine {
  text: Signal<string>
  sending: Signal<boolean>
  typed: Signal<number>
  pending: string[]
}

export class Computer {
  readonly name: string
  /** Where its API is on the page's origin. */
  readonly base: string
  readonly credential: Credential
  instance: string | undefined

  /** What the watch rebuilt. */
  readonly view = signal<View>(empty)
  /** Whether a snapshot arrived: until then, no session is known to be gone. */
  readonly loaded = signal(false)
  /** Whether the watch delivers. */
  readonly live = signal(false)
  /** When its watch last delivered, as of the moment it stopped: what a list of it is as of. */
  readonly heard = signal(0)
  /** Why it does not. */
  readonly problem = signal<Error | null>(null)
  /** What it said of itself when the watch last started. */
  readonly info = signal<InfoDoc | null>(null)
  /** What the person has seen of it, once its instance is known. */
  readonly seen = signal<Seen | null>(null)
  /** Requests the person decided from this page, hidden before the watch says they closed. */
  readonly decided = signal<ReadonlySet<string>>(new Set())
  /** Where its agents may start, and the repositories of its sessions' directories. */
  readonly places = signal<Read<PlacesDoc['places']>>({})
  /** The credentials it admits: this device's, and every other's. */
  readonly devices = signal<Read<Device[]>>({})
  /** What its sessions run, by the last read of them (pulse). */
  readonly pulse = signal<Read<Pulse>>({})
  /** Whether it may read a turn whole: until it refuses to as asked wrongly, as a tmag of 0.8.0 or before does. */
  readonly wholes = signal(true)

  /** Its version, when it is older than the page needs. */
  readonly outdated = computed(() => {
    const v = this.info.value?.version
    return v && older(v, minimum) ? v : ''
  })
  /** Whether one of its sessions works. */
  readonly #works = computed(() => [...this.view.value.sessions.values()].some((s) => s.state === 'working'))

  readonly #hooks: Hooks
  /** What storage held of what was seen: not looked up yet, none, or that. */
  #stored: Seen | null | undefined = undefined
  #cursor: string | null = null
  #stream: AbortController | null = null
  #retry: ReturnType<typeof setTimeout> | undefined
  #ask: ReturnType<typeof setTimeout> | undefined
  /** Whether it said which instance it is since the page made it. */
  #identified = false
  #failures = 0
  /** How many times the page asked the computer what it is. */
  #asked = 0
  /** When the watch last delivered, or an attempt at it began: a stream quiet for long is gone. */
  #heard = 0
  /** When the watch last delivered. */
  #delivered = 0
  #gone = false
  readonly #turns = new Map<string, Signal<Read<Turn[]>>>()
  readonly #earlier = new Map<string, Signal<Earlier>>()
  readonly #screens = new Map<string, Signal<Read<ScreenDoc>>>()
  readonly #stopped = new Map<string, string>()
  readonly #requests = new Map<string, Signal<Read<RequestDoc>>>()
  readonly #changes = new Map<string, Signal<Read<ChangesDoc['changes']>>>()
  /** The base the changes of each session and place are compared with, once one is known. */
  readonly #bases = new Map<string, Compared>()
  readonly #wanted = new Map<string, Signal<Asked | null>>()
  readonly #patches = new Map<string, Signal<Read<PatchDoc>>>()
  readonly #last = new Map<string, Signal<Read<Turn | null>>>()
  readonly #lastAt = new Map<string, string>()
  readonly #dirs = new Map<string, Signal<Read<DirDoc['dir']>>>()
  /** The directories of sessions a read of the places began after it saw. */
  readonly #placed = new Set<string>()
  readonly #sent = new Map<string, Signal<readonly Sent[]>>()
  #sends = 0
  readonly #drafts = new Map<string, Signal<string>>()
  readonly #lines = new Map<string, KeyLine>()
  readonly #comments = new Map<string, Signal<readonly Comment[]>>()
  readonly #writing = new Map<string, Signal<Comment | null>>()
  readonly #running = new Map<Signal<unknown>, { again: boolean; began: number; done: Promise<void> }>()
  #begun = 0
  /** The next read of what its sessions run, once one is due. */
  #beat: ReturnType<typeof setTimeout> | undefined
  /** Whether a read of what its sessions run is on its way. */
  #beating = false
  /** When the last read of what its sessions run ended. */
  #beaten = 0
  /** Whether it answered a read of what its sessions run without saying, as a tmag of before does: asked again once it said what it is. */
  #pulseless = false
  readonly #left = new Map<string, Signal<Read<LeftChanges>>>()
  readonly #leftAt = new Map<string, string>()
  /** The time a session last ran in each place whose changes since their base were read for it. */
  readonly #placeAt = new Map<string, string>()

  constructor(saved: Saved, hooks: Hooks) {
    this.name = saved.name
    this.base = saved.name ? `/${saved.name}` : ''
    this.credential = saved.credential
    this.instance = saved.instance
    this.#hooks = hooks
    if (saved.instance) {
      this.#keptFrom()
      this.#lookUp(saved.instance)
    }
    // What its sessions run is read from the moment one works while its
    // watch delivers.
    effect(() => {
      if (this.live.value && this.#works.value) this.#pulseSoon()
    })
  }

  /** How the page keeps it. */
  saved(): Saved {
    return { name: this.name, credential: this.credential, ...(this.instance ? { instance: this.instance } : {}) }
  }

  // can says whether it serves an operation: where it does not say, only
  // what every computer the page works with serves.
  can(operation: string): boolean {
    // One that said what it is but not which computer it is serves nothing.
    if (this.info.value && !this.info.value.instance) return false
    const ops = this.info.value?.operations
    return ops
      ? ops.includes(operation)
      : ['list', 'inspect', 'watch', 'read', 'request', 'send', 'interrupt', 'answer'].includes(operation)
  }

  // authorized runs a request with the credential. A computer that no longer
  // accepts it is forgotten.
  async #authorized<T>(run: (token: string) => Promise<T>): Promise<T> {
    try {
      return await run(this.credential.token)
    } catch (e) {
      if (e instanceof api.Failure && e.status === 401 && !this.#gone) {
        this.#hooks.lost(this, 'no longer accepts this device: its credential was revoked or expired.')
      }
      throw e
    }
  }

  // The watch: one stream while the page works with the computer, resumed
  // from its cursor after it breaks, sooner the less it has failed. tmag
  // pings every 15 s, so a stream quiet for 45 s is gone even if the network
  // did not say so, and one that ends, as a proxy ends one it finds idle,
  // broke on the way: either way the computer does not answer until the
  // next one delivers, as the page says. A computer shows nothing until it
  // said which instance it is, so that the page never works with one
  // computer twice.
  async connect(): Promise<void> {
    clearTimeout(this.#retry)
    if (this.#stream || this.#gone) return
    // One attempt owns the connection from here, its identification too.
    const ctl = new AbortController()
    this.#stream = ctl
    this.#heard = Date.now()
    if (!this.#identified) {
      try {
        const asked = ++this.#asked
        const info = await this.#authorized((t) => api.get<InfoDoc>(this.base, t, 'info', {}, ctl.signal))
        if (!this.#gone && asked === this.#asked) this.learn(info)
      } catch (e) {
        if (!ctl.signal.aborted) this.problem.value = e as Error
      }
      if (this.#stream !== ctl || this.#gone) return
      if (!this.#identified) {
        this.#stream = null
        if (ctl.signal.aborted) return this.connect() // the page woke: at once
        this.#failures++
        this.#retry = setTimeout(() => this.connect(), Math.min(15_000, 500 * 2 ** this.#failures))
        return
      }
    }
    const quiet = setInterval(() => {
      if (Date.now() - this.#heard <= 45_000) return
      this.problem.value = new api.Failure(0, 'network', 'the stream fell quiet')
      ctl.abort()
    }, 5_000)
    try {
      await this.#authorized((token) =>
        api.watch(this.base, token, {
          since: this.#cursor,
          signal: ctl.signal,
          onAlive: () => {
            this.#heard = this.#delivered = Date.now()
            this.#failures = 0
            if (!this.live.value) {
              batch(() => {
                this.live.value = true
                this.problem.value = null
              })
              void this.#check()
            }
          },
          onDoc: (doc, at) => {
            if (at) this.#cursor = at
            batch(() => {
              if (doc.type === 'snapshot') this.loaded.value = true
              this.view.value = apply(this.view.value, doc)
              if (doc.type !== 'panes')
                this.#placesFor(
                  doc.type === 'snapshot' || doc.event.event === 'SessionEnd' || doc.event.event === 'Exit',
                )
              if (doc.type !== 'snapshot') return
              if (this.seen.value) this.#see(kept(this.seen.value, this.view.value))
              else this.#seenReady()
            })
          },
        }),
      )
      if (!ctl.signal.aborted) this.problem.value = new api.Failure(0, 'network', 'the stream ended')
    } catch (e) {
      this.problem.value = e as Error
    } finally {
      clearInterval(quiet)
      if (this.#stream === ctl) this.#stream = null
      batch(() => {
        this.heard.value = this.#delivered
        this.live.value = false
      })
    }
    if (this.#gone || this.#stream) return
    if (ctl.signal.aborted) return this.connect() // fell quiet, or the page woke: at once
    this.#failures++
    this.#retry = setTimeout(() => this.connect(), Math.min(15_000, 500 * 2 ** this.#failures))
  }

  // check reads what the computer says of itself each time the watch starts:
  // it may have updated tmag, or gone back to an older one, meanwhile.
  async #check() {
    try {
      const asked = ++this.#asked
      const info = await this.#authorized((t) => api.get<InfoDoc>(this.base, t, 'info', {}))
      // Only what it said last counts: an older answer may be another instance's.
      if (this.#gone || asked !== this.#asked) return
      this.learn(info)
    } catch {
      // The watch says why the computer does not answer. One that delivers
      // and says nothing of itself is asked again: which instance it is
      // decides whether the page works with it twice.
      clearTimeout(this.#ask)
      if (!this.#gone && this.live.value) this.#ask = setTimeout(() => void this.#check(), 10_000)
    }
  }

  /** What the computer says it is, if no later question of the page's was asked meanwhile. */
  async ask(signal?: AbortSignal): Promise<InfoDoc | null> {
    const asked = ++this.#asked
    const info = await api.get<InfoDoc>(this.base, this.credential.token, 'info', {}, signal).catch(() => null)
    return asked === this.#asked && !this.#gone ? info : null
  }

  /** What the computer said of itself, which names the instance it is. */
  learn(info: InfoDoc) {
    if (this.#gone) return
    this.info.value = info
    // It may have updated tmag: what its sessions run is asked again, now
    // if one works, and a turn whole when the person asks for one.
    this.#pulseless = false
    this.wholes.value = true
    this.#pulseSoon()
    // A computer is the instance its info names: one that names none is no
    // computer the page works with, and shows nothing until it names one.
    if (!info.instance) {
      this.#identified = false
      batch(() => {
        this.view.value = empty
        this.loaded.value = false
        // What it shows again comes from a snapshot of its own.
        this.#cursor = null
        this.problem.value = new Error(
          'tmag on the computer does not say which computer it is, which the page needs. Update it.',
        )
      })
      // A watch that delivers ends, and the computer is asked again.
      if (this.live.value) this.#stream?.abort()
      return
    }
    if (info.instance !== this.instance) {
      // What the person wrote is kept by the instance it was for: the
      // instance here reads what was written for it. What they wrote here
      // before the computer said which instance it is was for this one: it
      // stays as they wrote it, and is kept as the instance's from now on.
      if (this.instance) {
        this.#drafts.clear()
        this.#lines.clear()
        this.#comments.clear()
        this.#writing.clear()
      }
      this.#sent.clear()
      this.instance = info.instance
      this.#keptFrom()
      this.seen.value = null
      this.#lookUp(info.instance)
      this.#hooks.saved(this)
    }
    this.#hooks.identified(this)
    this.#identified = !this.#gone
  }

  // What the person has seen of the computer is kept under its instance, so
  // that it survives the computer moving to another address. Until storage
  // was read, nothing is seen; then what it held, of the sessions the watch
  // shows; or, with nothing stored, what the first snapshot shows ended.
  #lookUp(instance: string) {
    let stored: unknown = null
    try {
      stored = JSON.parse(localStorage.getItem(`tmag.seen.${instance}`) ?? 'null')
    } catch {}
    const valid =
      !!stored &&
      typeof stored === 'object' &&
      !Array.isArray(stored) &&
      Object.values(stored).every((t) => typeof t === 'string')
    this.#stored = valid ? (stored as Seen) : null
    this.#seenReady()
  }

  #seenReady() {
    if (this.seen.value || this.#stored === undefined) return
    if (this.#stored) this.#see(this.loaded.value ? kept(this.#stored, this.view.value) : this.#stored)
    else if (this.loaded.value) this.#see(firstSeen(this.view.value))
  }

  #see(seen: Seen) {
    if (seen === this.seen.value) return
    this.seen.value = seen
    if (this.instance) localStorage.setItem(`tmag.seen.${this.instance}`, JSON.stringify(seen))
  }

  /** The person looks at a session: the turn it ended is seen, once what was seen is known. */
  looked(id: string) {
    const s = find(this.view.value, id)
    const seen = this.seen.value
    if (s && seen) this.#see(look(seen, s))
  }

  stop() {
    clearTimeout(this.#retry)
    clearTimeout(this.#ask)
    clearTimeout(this.#beat)
    this.#beat = undefined
    this.#stream?.abort()
    this.#stream = null
    this.live.value = false
  }

  /** The page forgets the computer: it stops, and reads nothing more. */
  forget() {
    this.#gone = true
    this.stop()
  }

  // wake resumes the watch at once when the page shows again: a phone may
  // have suspended it in the background without ending it.
  wake() {
    if (this.#stream && Date.now() - this.#heard > 20_000) this.#stream.abort()
    else void this.connect()
    this.#pulseSoon()
  }

  // pulsing says whether what its sessions run is read now: while the page
  // shows, its watch delivers and one of them works, where it serves a list
  // and says what they run.
  #pulsing() {
    const hidden = typeof document !== 'undefined' && document.hidden
    return !this.#gone && !this.#pulseless && !hidden && this.live.value && this.#works.value && this.can('list')
  }

  // pulseSoon reads what its sessions run once the last read is a beat old,
  // at once for the first, one read after another.
  #pulseSoon() {
    if (this.#beat !== undefined || this.#beating || !this.#pulsing()) return
    const wait = Math.max(0, this.#beaten + beat - Date.now())
    this.#beat = setTimeout(() => {
      this.#beat = undefined
      void this.#pulseRead()
    }, wait)
  }

  // pulseRead reads what every session runs and says it works on, with when
  // tmag read it, which no event reports, apart from the view the watch
  // rebuilds; then the next, a beat after, while it is due. A failed read
  // keeps what came before. A tmag that does not say what they run says
  // nothing more of it until it says what it is again.
  async #pulseRead() {
    if (!this.#pulsing()) return
    this.#beating = true
    const began = ++this.#begun
    try {
      const doc = await this.#authorized((t) => api.get<RunsDoc>(this.base, t, 'list', { calls: 1 }))
      if (this.#gone) return
      if (typeof doc.at !== 'string' || !doc.sessions?.every((r) => Array.isArray(r.calls))) {
        this.#pulseless = true
        this.pulse.value = {}
        return
      }
      const runs = new Map(doc.sessions.map((r) => [`${r.agent}/${r.id}`, r]))
      this.pulse.value = { value: { at: Date.parse(doc.at), received: Date.now(), runs }, began }
    } catch (e) {
      if (!this.#gone) this.pulse.value = { ...this.pulse.value, error: e as Error }
    } finally {
      this.#beating = false
      this.#beaten = Date.now()
      this.#pulseSoon()
    }
  }

  #slot<T>(m: Map<string, Signal<Read<T>>>, key: string): Signal<Read<T>> {
    const s = m.get(key) ?? signal<Read<T>>({})
    m.set(key, s)
    return s
  }

  /** A session's last turns, as its last read of them gave. */
  turnsOf = (id: string) => this.#slot(this.#turns, id)
  /** The turns a session shows before its last turns, read or kept since the page read them, in memory only. */
  earlierOf(id: string): Signal<Earlier> {
    const s = this.#earlier.get(id) ?? signal<Earlier>(none)
    this.#earlier.set(id, s)
    return s
  }
  screenOf = (id: string) => this.#slot(this.#screens, id)
  requestOf = (id: string) => this.#slot(this.#requests, id)
  /** What a session's directory, or a place's work tree, changed since its base. */
  changesOf = (w: Where) => this.#slot(this.#changes, keyOf(w))
  /** A file's patch, since the commit a list of changes compared with, or against HEAD. */
  patchOf = (w: Where, file: string, base?: string) =>
    this.#slot(this.#patches, `${keyOf(w)}\u0000${base ?? ''}\u0000${file}`)

  /** The base the person asked changes to be compared with, until their list shows it. */
  askedOf(w: Where): Signal<Asked | null> {
    const key = keyOf(w)
    const s = this.#wanted.get(key) ?? signal<Asked | null>(null)
    this.#wanted.set(key, s)
    return s
  }
  /** A session's last turn, read for the lists. */
  lastOf = (id: string) => this.#slot(this.#last, id)
  /** A directory's subdirectories and repository. */
  dirOf = (path: string) => this.#slot(this.#dirs, path)
  /** What the work tree of a place agents left changed against HEAD, as of when an agent last ran there. */
  leftOf = (dir: string) => this.#slot(this.#left, dir)

  /**
   * A session's last turn as last read, by its own read or by the read of
   * its turns, whichever began later: null for none, undefined before either.
   */
  latest(id: string): Turn | null | undefined {
    const one = this.lastOf(id).value
    const all = this.turnsOf(id).value
    if (all.value && (all.began ?? 0) > (one.began ?? 0)) return all.value[all.value.length - 1] ?? null
    return one.value
  }

  /** The repository a directory is in, as tmag last said, if it did. */
  repoAt(dir: string): Repo | undefined {
    const listed = this.dirOf(dir).value.value
    if (listed) return listed.repo
    return this.places.value.value?.recent.find((p) => p.dir === dir)?.repo
  }

  // scope is what the person's writing is kept under: the instance it is for,
  // whichever address it is at, as what they saw is; an address only until
  // the computer said which instance it is.
  #scope(): string {
    return this.instance ? `i:${this.instance}` : `a:${this.name}`
  }

  // keptFrom takes on what the person wrote at this address before the
  // computer said which instance it is, and what a page that kept writing by
  // address kept here, as the instance it now names.
  #keptFrom() {
    for (const kind of ['draft', 'comments', 'writing']) {
      for (const prefix of [`tmag.${kind}.a:${this.name}/`, `tmag.${kind}.${this.name}/`]) {
        for (const key of Object.keys(sessionStorage)) {
          if (!key.startsWith(prefix)) continue
          const to = `tmag.${kind}.${this.#scope()}/${key.slice(prefix.length)}`
          const was = sessionStorage.getItem(key)
          if (was && !sessionStorage.getItem(to)) sessionStorage.setItem(to, was)
          sessionStorage.removeItem(key)
        }
      }
    }
  }

  /** Keeps a prompt for a session of an instance the page does not show now, should it show it again. */
  static keepFor(instance: string, id: string, text: string) {
    const key = `tmag.draft.i:${instance}/${id}`
    const was = sessionStorage.getItem(key)
    sessionStorage.setItem(key, was ? `${text}\n\n${was}` : text)
  }

  // kept is a signal of what the person writes for a session, kept in this
  // tab's storage under key, as save writes it, while it holds something.
  #kept<T>(m: Map<string, Signal<T>>, id: string, kind: string, load: (kept: string) => T, save: (v: T) => string) {
    const s = m.get(id)
    if (s) return s
    // The key follows the scope at each write: what is written before the
    // computer said which instance it is goes to the instance after.
    const key = () => `tmag.${kind}.${this.#scope()}/${id}`
    const kept = sessionStorage.getItem(key())
    let start = load('')
    try {
      if (kept) start = load(kept)
    } catch {}
    const held = signal<T>(start)
    effect(() => {
      const v = save(held.value)
      if (v) sessionStorage.setItem(key(), v)
      else sessionStorage.removeItem(key())
    })
    m.set(id, held)
    return held
  }

  /** The prompt the person is writing to a session, or one a pane holds for the session it will show. */
  draftOf = (id: string) =>
    this.#kept(
      this.#drafts,
      id,
      'draft',
      (kept) => kept,
      (v) => v,
    )

  /** The line over a target's keys, a session's or a pane's, and the keys it sent last, while the page runs. */
  lineOf(target: string): KeyLine {
    const line = this.#lines.get(target) ?? { text: signal(''), sending: signal(false), typed: signal(0), pending: [] }
    this.#lines.set(target, line)
    return line
  }

  /** Whether it types a key: one it lists, or where it lists none, one every tmag that types keys types. */
  canKey(key: string): boolean {
    if (!this.can('keys')) return false
    return (this.info.value?.keys ?? (keyNames as readonly string[])).includes(key)
  }

  /**
   * Why keys for a target wait, if they do: 'stale' while its screen could
   * not be read again, or the watch does not deliver, when what the page
   * shows may be out of date; 'busy' while keys are on their way, until a
   * read that began after they arrived shows the screen.
   */
  keysWait(target: string): 'stale' | 'busy' | undefined {
    const read = this.screenOf(target).value
    if (!this.live.value || read.error) return 'stale'
    const line = this.lineOf(target)
    if (line.sending.value || (read.began ?? 0) <= line.typed.value) return 'busy'
    return undefined
  }

  // press types a key into what a target shows for the person, as tmag keys
  // does, on the screen the page shows: the line over the keys first, if it
  // holds anything. Keys pressed while keys are on their way follow them, as
  // many as one action types, in one action on the screen tmag read once
  // those were typed, or else on one the page reads after them, as it does
  // where it read the screen meanwhile; unless typing those and reading
  // their screen took longer than following, the screen could not be read,
  // or the watch stopped delivering: then they are dropped, as they are once
  // keys were not typed, since nothing is typed on a screen the person did
  // not see. A key pressed while keys wait otherwise is dropped too. It ends
  // once the keys, and those that followed them, were typed, or with why
  // they were not; a key that follows others ends at once.
  async press(target: string, key: string): Promise<void> {
    const line = this.lineOf(target)
    if (line.sending.value) {
      if (line.pending.length < maxKeys) line.pending.push(key)
      return
    }
    const slot = this.screenOf(target)
    let screen = slot.value.value?.screen
    if (!screen || this.keysWait(target)) return
    line.sending.value = true
    let keys = [key]
    let text = line.text.value
    try {
      for (;;) {
        const since = Date.now()
        const shown = slot.value
        const at = this.#begun
        const done = await this.act<KeysDoc>({ verb: 'keys', target, screen, keys, ...(text ? { text } : {}) })
        // What the person wrote meanwhile stays for the next key.
        if (line.text.value.startsWith(text)) line.text.value = line.text.value.slice(text.length)
        // A screen tmag read once they were typed shows at once, unless the
        // page read the screen meanwhile, or reads it as asked since they
        // went, which may have shown it later than tmag did; else the page
        // reads it, before keys that follow go on it.
        const after = done?.read
        const readSince = slot.value !== shown || (this.#running.get(slot)?.began ?? 0) > at
        if (typeof after?.text === 'string' && !readSince) {
          batch(() => {
            line.typed.value = this.#begun
            slot.value = { value: after, began: ++this.#begun }
          })
        } else {
          line.typed.value = this.#begun
          await this.loadScreen(target)
        }
        const read = slot.value
        screen = read.value?.screen
        if (!line.pending.length || !screen || read.error || !this.live.value || Date.now() - since > following) return
        keys = line.pending.splice(0, maxKeys)
        text = ''
      }
    } catch (e) {
      line.typed.value = this.#begun
      void this.loadScreen(target)
      throw e
    } finally {
      batch(() => {
        line.pending.length = 0
        line.sending.value = false
      })
    }
  }

  /** What the person says of the lines of a session's changes, until it goes in a prompt. */
  commentsOf = (id: string) =>
    this.#kept<readonly Comment[]>(
      this.#comments,
      id,
      'comments',
      (kept) => {
        const said: unknown = kept ? JSON.parse(kept) : []
        return Array.isArray(said) ? said.filter(isComment) : []
      },
      (v) => (v.length ? JSON.stringify(v) : ''),
    )

  /** The comment the person is writing on a line of a session's changes, if one. */
  writingOf = (id: string) =>
    this.#kept<Comment | null>(
      this.#writing,
      id,
      'writing',
      (kept) => {
        const writing: unknown = kept ? JSON.parse(kept) : null
        return isComment(writing) ? writing : null
      },
      (v) => (v ? JSON.stringify(v) : ''),
    )

  #going = (id: string) => `${this.#scope()}\u0000${id}`

  /** Whether a prompt or an interrupt is on its way to a session of the instance it is now. */
  isSending = (id: string) => sending.value.has(this.#going(id))

  /** What the page sent a session that its turns do not show yet. */
  sentTo(id: string): Signal<readonly Sent[]> {
    const s = this.#sent.get(id) ?? signal<readonly Sent[]>([])
    this.#sent.set(id, s)
    return s
  }

  /** How many reads began: a read whose began is above a count taken now began after it. */
  get begun() {
    return this.#begun
  }

  // read runs load now, or once more after the run in flight for the same
  // slot, so that what it shows is never older than what asked for it, and
  // ends once what it read shows. What it read goes to got as it shows,
  // with what showed before; a read that began before what the slot shows,
  // as a screen keys read since is, shows nothing. A forgotten computer
  // reads nothing.
  #read<T>(
    into: Signal<Read<T>>,
    load: (token: string) => Promise<T>,
    got?: (value: T, was: T | undefined) => void,
  ): Promise<void> {
    if (this.#gone) return Promise.resolve()
    const run = this.#running.get(into)
    if (run) {
      run.again = true
      return run.done
    }
    const next = { again: false, began: 0, done: Promise.resolve() }
    this.#running.set(into, next)
    next.done = (async () => {
      do {
        next.again = false
        if (this.#gone) break
        const began = ++this.#begun
        next.began = began
        try {
          const value = await this.#authorized(load)
          if (this.#gone) break
          if ((into.value.began ?? 0) > began) continue
          batch(() => {
            const was = into.value.value
            into.value = { value, began }
            got?.(value, was)
          })
        } catch (e) {
          if (this.#gone) break
          if ((into.value.began ?? 0) > began) continue
          into.value = { ...into.value, error: e as Error }
        }
      } while (next.again)
      this.#running.delete(into)
    })()
    return next.done
  }

  // loadTurns reads a session's last turns. The turns that leave them stay
  // shown before them, while each read follows on from the one before.
  loadTurns(id: string) {
    // What the read that gave them said of the turns before them.
    let earlier: boolean | undefined
    this.#read(
      this.turnsOf(id),
      async (t) => {
        const doc = await api.get<TurnsDoc>(this.base, t, 'read', { target: id, turns: lastTurns })
        earlier = doc.earlier
        return doc.turns
      },
      (turns, was) => {
        this.#settle(id, turns)
        const before = this.earlierOf(id)
        before.value = carry(before.value, was, turns, earlier)
      },
    )
  }

  /**
   * Reads the turns of a session before the first it shows, as many as a
   * read of its last turns gives, where its transcript holds any: they show
   * before it, unless another turn shows first by then. It ends once they
   * show, or fails as the read did.
   */
  async loadEarlier(id: string): Promise<void> {
    const into = this.earlierOf(id)
    const before = cursor(into.value, this.turnsOf(id).value.value ?? [])
    if (!before || this.#gone) return
    const doc = await this.#authorized((t) =>
      api.get<TurnsDoc>(this.base, t, 'read', { target: id, turns: lastTurns, before }),
    )
    if (!this.#gone) into.value = paged(into.value, this.turnsOf(id).value.value ?? [], before, doc)
  }

  // settle keeps what was sent to a session that its turns do not show yet.
  #settle(id: string, turns: readonly Turn[]) {
    const into = this.#sent.get(id)
    if (into?.value.length) into.value = unread(into.value, turns, find(this.view.value, id))
  }

  /** Reads what a target shows; it ends once that shows. */
  loadScreen(target: string): Promise<void> {
    return this.#read(this.screenOf(target), (t) => api.get<ScreenDoc>(this.base, t, 'read', { target, lines: 120 }))
  }

  // reply reads the whole reply of a session's turn, which a read of its
  // turns cuts at 16 KiB, while that turn is the last the session ended:
  // undefined once another ended since.
  async reply(id: string, turn: string): Promise<string | undefined> {
    const last = await this.#authorized((t) => api.get<ReplyDoc>(this.base, t, 'read', { target: id, last: 1 }))
    return turn && last.turn === turn ? last.text : undefined
  }

  // wholeTurn reads one of a session's turns whole, nothing of it cut, its
  // reply, which a read of its turns cuts at 16 KiB, and every update, of
  // which that gives the last 20 within 2 KiB each: undefined from a tmag
  // that reads no turn whole, as one of 0.8.0 or before refuses to as asked
  // wrongly, which is then asked no more until it says what it is again.
  async wholeTurn(id: string, turn: string): Promise<Turn | undefined> {
    if (!this.wholes.value) return undefined
    try {
      return (await this.#authorized((t) => api.get<TurnsDoc>(this.base, t, 'read', { target: id, turn }))).turns[0]
    } catch (e) {
      if (!(e instanceof api.Failure && e.status === 400 && e.code === 'usage')) throw e
      this.wholes.value = false
      return undefined
    }
  }

  // stopped says whether the person stopped the turn of a session from this
  // page: what it left without a reply was stopped, not unanswered.
  stopped(id: string, turn: string | undefined): boolean {
    return !!turn && this.#stopped.get(id) === turn
  }

  async #changesSince(token: string, w: Where, base?: string) {
    const params = base === undefined ? paramsOf(w) : { ...paramsOf(w), base }
    return (await api.get<ChangesDoc>(this.base, token, 'changes', params)).changes
  }

  // loadChanges reads what a session's directory, or a place's work tree,
  // changed since its base: the one the person asked for, which it then
  // keeps, or else the one before; the one the person named, or else the
  // first ref tried that names a commit, kept until it no longer does. Every
  // read of the same changes runs here, one after another, each with the
  // base as it is when it begins. A tmag that compares only with HEAD
  // answers without a base, and is asked again the same way.
  loadChanges(w: Where) {
    const key = keyOf(w)
    const asked = this.askedOf(w)
    this.#read(this.changesOf(w), async (t) => {
      const ask = asked.value
      if (ask && !ask.error) {
        try {
          const changes = await this.#changesSince(t, w, ask.ref)
          if (!changes.base) throw new Error('tmag on this computer compares a directory only with HEAD.')
          this.#bases.set(key, { ref: ask.ref, named: true })
          if (asked.value === ask) asked.value = null
          return changes
        } catch (e) {
          if (asked.value === ask) asked.value = { ref: ask.ref, error: e as Error }
        }
      }
      const at = this.#bases.get(key)
      if (at) {
        try {
          return await this.#changesSince(t, w, at.ref)
        } catch (e) {
          if (at.named || !noBase(e)) throw e
          this.#bases.delete(key)
        }
      }
      for (const ref of tried) {
        try {
          const changes = await this.#changesSince(t, w, ref)
          if (changes.base) this.#bases.set(key, { ref, named: false })
          return changes
        } catch (e) {
          if (!noBase(e)) throw e
        }
      }
      return this.#changesSince(t, w)
    })
  }

  // loadPlace reads what the work tree of a place agents left changed since
  // its base, as its stage shows it, as the list reads the place: once for
  // each time tmag names a session last ran there, and again after a read
  // that failed.
  loadPlace(dir: string, at: string) {
    if (!due(this.#placeAt.get(dir), at, this.changesOf({ dir }).value.error)) return
    this.#placeAt.set(dir, at)
    this.loadChanges({ dir })
  }

  /**
   * Asks for changes compared with a ref the person names: the next read of
   * them compares with it, and keeps it once it did; one that names no
   * commit, or a tmag that compares only with HEAD, is refused, as askedOf
   * then says, and the base before stays.
   */
  compare(w: Where, ref: string) {
    this.askedOf(w).value = { ref }
    this.loadChanges(w)
  }

  loadPatch(w: Where, file: string, base?: string) {
    const params = base === undefined ? { ...paramsOf(w), file } : { ...paramsOf(w), file, base }
    this.#read(this.patchOf(w, file, base), (t) => api.get<PatchDoc>(this.base, t, 'changes', params))
  }

  /**
   * What the person said of the lines of a session's changes, written as a
   * prompt: each line numbered as its file's patch, read since the base the
   * list compared with, has it now, where it is found there.
   */
  review(id: string): string {
    const base = this.changesOf(id).value.value?.base
    const rowsOf = (file: string) =>
      lines(trusted(this.patchOf(id, file, base?.commit).value.value, base?.commit) ?? '')
    return prompt(this.commentsOf(id).value, rowsOf, base?.ref)
  }

  loadDevices() {
    this.#read(this.devices, async (t) => (await api.get<DevicesDoc>(this.base, t, 'credentials', {})).credentials)
  }

  /** Makes an invitation to pair another device, which this device's credential then pairs. */
  async invite(label: string): Promise<InvitationDoc['pairing']> {
    const doc = await this.#authorized((t) =>
      api.post<InvitationDoc>(
        this.base,
        t,
        'credentials/pair',
        { label },
        (d) => typeof d.pairing?.code === 'string' && typeof d.pairing.expires === 'string',
      ),
    )
    return doc.pairing
  }

  /** Revokes a credential, this device's included, with those it paired; the devices are read again unless this one went. */
  async revoke(id: string): Promise<RevokedDoc> {
    const doc = await this.#authorized((t) =>
      api.post<RevokedDoc>(
        this.base,
        t,
        'credentials/revoke',
        { credential: id },
        (d) => d.revoked === id && Array.isArray(d.paired),
      ),
    )
    if (doc.revoked !== this.credential.id && !doc.paired.includes(this.credential.id)) this.loadDevices()
    return doc
  }

  // loadLast reads a session's last turn, which names it in the lists and
  // wherever another session names it, once for each state and turn of the
  // session it is read for, however many ask for it; and again every
  // second, three times, while what it read lags what tmag reports, as
  // Claude Code may write a turn's reply after its Stop hook.
  loadLast(id: string, at: string) {
    if (this.#lastAt.get(id) === at && !this.lastOf(id).value.error) return
    this.#lastAt.set(id, at)
    const read = (n: number): Promise<void> =>
      this.#read(
        this.lastOf(id),
        async (t) => (await api.get<TurnsDoc>(this.base, t, 'read', { target: id, turns: 1 })).turns.at(-1) ?? null,
      ).then(() => {
        if (n === 3 || this.#lastAt.get(id) !== at || !lags(find(this.view.value, id), this.latest(id))) return
        setTimeout(() => {
          if (this.#lastAt.get(id) === at) void read(n + 1)
        }, 1000)
      })
    void read(0)
  }

  // loadLeft reads what the work tree of a place agents left changed against
  // HEAD, for the list, as it is due.
  loadLeft(dir: string, at: string) {
    if (!due(this.#leftAt.get(dir), at, this.leftOf(dir).value.error)) return
    this.#leftAt.set(dir, at)
    // A read asked for while one runs runs after it, for the time asked last.
    this.#read(this.leftOf(dir), async (t) => {
      const asked = this.#leftAt.get(dir) ?? at
      return { at: asked, changes: (await api.get<ChangesDoc>(this.base, t, 'changes', { dir })).changes }
    })
  }

  loadPlaces() {
    this.#read(this.places, async (t) => (await api.get<PlacesDoc>(this.base, t, 'dirs', {})).places)
  }

  loadDir(path: string) {
    this.#read(this.dirOf(path), async (t) => (await api.get<DirDoc>(this.base, t, 'dirs', { dir: path })).dir)
  }

  // placesFor reads where agents start with each snapshot and as a session
  // ends, which leaves a place that says when an agent last ran there, and
  // once the watch shows a session in a directory no read of them asked
  // about yet: the repository it is in decides its project.
  #placesFor(all: boolean) {
    if (!this.can('dirs')) return
    const fresh = [...this.view.value.sessions.values()].flatMap((s) =>
      s.cwd && !this.#placed.has(s.cwd) ? [s.cwd] : [],
    )
    if (!all && !fresh.length) return
    for (const dir of fresh) this.#placed.add(dir)
    this.loadPlaces()
  }

  loadRequest(session: string, request: string) {
    this.#read(this.requestOf(request), (t) =>
      api.get<RequestDoc>(this.base, t, 'request', { target: session, request }),
    )
  }

  async act<T = unknown>(action: Action): Promise<T> {
    // A prompt is known by its text and the session's state as it goes,
    // before the session can start on it.
    const send = action.verb === 'send'
    const shown = send ? (this.turnsOf(action.target).value.value ?? []) : []
    const text = send ? action.text.trim() : ''
    const was = 'target' in action ? find(this.view.value, action.target) : undefined
    const instance = this.instance
    const on = action.verb === 'send' || action.verb === 'interrupt' ? this.#going(action.target) : undefined
    if (on) sending.value = new Set(sending.value).add(on)
    let result: T
    try {
      result = await this.#authorized((t) => api.act<T>(this.base, t, action))
    } finally {
      if (on) {
        const left = new Set(sending.value)
        left.delete(on)
        sending.value = left
      }
    }
    // What another instance answers at this address since is not this one's.
    if (this.instance !== instance) return result
    if (action.verb === 'answer') this.decided.value = new Set(this.decided.value).add(action.request)
    if (action.verb === 'interrupt' && was?.turn) this.#stopped.set(action.target, was.turn)
    if (send && follows(text)) {
      const into = this.sentTo(action.target)
      into.value = [
        ...into.value,
        { id: ++this.#sends, text, seen: told(shown, text), ended: was && ended(was), since: was?.since },
      ]
      this.#settle(action.target, this.turnsOf(action.target).value.value ?? [])
    }
    return result
  }
}
