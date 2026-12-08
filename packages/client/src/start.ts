// What the start sheet shows on a computer before the person changes it:
// the directory an agent would start in, the agents and templates the
// computer offers, the agent it would start there, the agents that run
// there already and whether it starts in a worktree of its own; and what a
// start that failed ended in, and where to see it.

import { Failure } from './api'
import { treeOf } from './attention'
import type { Computer } from './computer'
import { startable, type Template } from './contract'
import { explain, outcome, refusal } from './explain'
import { expand, tilde } from './places'
import type { Route } from './route'
import { sessions } from './view'

/** An agent tmag starts by its name. */
export type Agent = (typeof startable)[number]

/** What a start runs: an agent by its name, or a template the person set. */
export type Who = { agent: Agent } | { template: string }

/** A computer the sheet works on, as the instance it was when the sheet showed it. */
export interface Pin {
  c: Computer
  instance?: string
}

/** What the sheet shows and keeps, for one start link. */
export interface Sheet {
  /** The link it was opened at: a computer's address, a directory, and whether it resumes there. */
  at: string
  linked?: string
  resumes?: true
  /** Whether a computer it shows changed what it is while it was open. */
  changed: boolean
  /** The computer it works on, once it showed one. */
  pinned: Pin | null
  /** The directory, once it showed one or the person typed one. */
  typed: string | null
  /** Whether the picker is open, once the person said. */
  opened: boolean | null
  /** The agent, once it showed one or the person picked one. */
  who: Who | null
  /** Whether the person picked the agent. */
  chose: boolean
  template: string
  /** Whether it starts in a worktree of its own, once it showed whether or the person said. */
  worktree: boolean | null
  /** Whether the person said whether it starts in a worktree. */
  split: boolean
  /** The branch of its worktree. */
  branch: string
  /** Whether the person asked for the agent's own picker of conversations, or the link did. */
  resume: boolean
}

export const opening = (at: string, linked: string | undefined, resumes?: true): Sheet => ({
  at,
  ...(linked ? { linked } : {}),
  ...(resumes ? { resumes } : {}),
  changed: false,
  pinned: null,
  typed: linked ?? null,
  opened: linked ? false : null,
  who: null,
  chose: false,
  template: '',
  worktree: null,
  split: false,
  branch: '',
  resume: !!resumes,
})

/** How a template is named, as `@tmag-start-NAME` names it. */
export const templateName = /^[a-z0-9][a-z0-9_-]{0,31}$/

/** An agent a computer starts, and whether tmag opens its own picker of conversations to resume. */
export interface Offer {
  agent: Agent
  resume: boolean
}

const isAgent = (name: string): name is Agent => (startable as readonly string[]).includes(name)

// offers is which agents a computer starts: those it says it has, and
// whether tmag resumes each; where it does not say, as an older tmag, every
// agent tmag starts, none resuming. A computer that lists where agents may
// start knows none until it said so.
export function offers(c: Computer): Offer[] | undefined {
  const every = startable.map((agent) => ({ agent, resume: false }))
  if (!c.can('dirs')) return every
  const read = c.places.value
  if (!read.value) return read.error ? every : undefined
  const listed = read.value.agents
  if (!listed) return every
  return listed.flatMap((a) => (isAgent(a.name) ? [{ agent: a.name, resume: a.resume === true }] : []))
}

// offerOf is what a computer offers of a template: its agent, which resumes
// where tmag says it does, as a template's own program may where the PATH
// has no program of its agent's; where tmag does not say, as an older one,
// as the computer offers its agent.
function offerOf(t: Template, agents: readonly Offer[] | undefined): Offer | undefined {
  if (!isAgent(t.agent)) return undefined
  return { agent: t.agent, resume: t.resume ?? agents?.find((a) => a.agent === t.agent)?.resume ?? false }
}

/** The directory a path the person typed names: absolute, with no slash at its end. */
export const chosen = (typed: string, home?: string) => expand(typed, home).replace(/(.)\/+$/, '$1')

// missing says whether the computer said a directory is none.
export const missing = (c: Computer, dir: string) => {
  const e = c.dirOf(dir).value.error
  return e instanceof Failure && e.code === 'not_found'
}

// beside is the agents of a computer that run in the work tree a directory
// is in, as far as tmag said which that is: its sessions', and those of the
// panes whose agents show no session yet.
export function beside(c: Computer, dir: string): string[] {
  if (!dir.startsWith('/')) return []
  const tree = (d: string) => treeOf({ dir: d, repo: c.repoAt(d) })
  const here = tree(dir)
  const v = c.view.value
  return [
    ...[...v.sessions.values()].flatMap((s) => (s.cwd && tree(s.cwd) === here ? [s.agent] : [])),
    ...v.panes.flatMap((p) => (p.agent && !p.session && p.cwd && tree(p.cwd) === here ? [p.agent] : [])),
  ]
}

// derive is what a sheet shows on a computer: the directory it keeps or
// would start in, the agents the computer offers, the one it would start
// and what the computer offers of what runs, an agent by its name or a
// template, and whether the directory is not known yet, until the computer
// said where its agents ran. It names no agent until the computer said
// which it has, and offers nothing of a template whose program it lacks.
// A worktree is offered where the directory is in a repository, or where
// the computer does not say whether it is; one is what the sheet would
// start in where other agents run in the directory's work tree, until the
// person says otherwise.
export function derive(c: Computer, s: Sheet) {
  const home = c.places.value.value?.home
  const value = s.typed ?? tilde(lastPlace(c) ?? '', home)
  const dir = chosen(value, home)
  const agents = offers(c)
  const there = agents && usual(c, dir, agents)
  const who: Who | undefined = s.who ?? (there ? { agent: there } : undefined)
  const templates = c.places.value.value?.templates ?? []
  const template = who && 'template' in who ? templates.find((t) => t.name === who.template && !t.missing) : undefined
  const offer = !who
    ? undefined
    : 'agent' in who
      ? agents?.find((a) => a.agent === who.agent)
      : template && offerOf(template, agents)
  const lists = c.can('dirs')
  const pending = s.typed === null && (lists ? !c.places.value.value && !c.places.value.error : !c.loaded.value)
  const absolute = dir.startsWith('/')
  const repo = absolute ? c.repoAt(dir) : undefined
  const read = lists && absolute ? c.dirOf(dir).value : undefined
  // Whether the computer said whether the directory is in a repository.
  const told = absolute && (!lists || !!repo || !!read?.value || !!read?.error)
  const trees = !!repo || !lists
  const others = beside(c, dir)
  const worktree = s.worktree ?? (trees && others.length > 0)
  return { home, value, dir, agents, who, offer, pending, repo, told, trees, others, worktree }
}

export type Derived = ReturnType<typeof derive>

// settle is what of a sheet's derived directory, agent and worktree it
// keeps: those it shows, never a directory it does not show yet, nor an
// agent before the computer said which it has, nor whether it starts in a
// worktree before the computer said whether the directory is in a
// repository.
export function settle(s: Sheet, d: Derived): Partial<Sheet> {
  if (!d.value) return {}
  return {
    ...(s.typed === null ? { typed: d.value } : {}),
    ...(s.who === null && d.who ? { who: d.who } : {}),
    ...(s.worktree === null && d.told ? { worktree: d.worktree } : {}),
  }
}

// placed is what a sheet shows anew once the person chose another
// directory: the agent usual there and whether it starts in a worktree
// there, unless the person said which.
export const placed = (s: Sheet): Partial<Sheet> => ({
  ...(s.chose ? {} : { who: null }),
  ...(s.split ? {} : { worktree: null }),
})

// lastPlace is where an agent of the computer ran last: the place it names
// first, where it names places, else where its latest session runs.
export function lastPlace(c: Computer): string | undefined {
  const first = c.places.value.value?.recent[0]
  if (first) return first.dir
  return sessions(c.view.value).find((s) => s.cwd)?.cwd
}

// usual is, of the agents a computer offers, the one that runs most of its
// sessions in a directory, else most of its sessions, else the first it
// offers: Claude Code, where it has it. Of two that run as many, the one
// whose session the view holds first.
export function usual(c: Computer, dir: string, offered: readonly Offer[]): Agent | undefined {
  const all = [...c.view.value.sessions.values()]
  const count = (list: typeof all) => {
    const n = new Map<Agent, number>()
    for (const { agent } of list) {
      const o = offered.find((x) => x.agent === agent)
      if (o) n.set(o.agent, (n.get(o.agent) ?? 0) + 1)
    }
    return [...n].sort((a, b) => b[1] - a[1])[0]?.[0]
  }
  const here = all.filter((s) => s.cwd && dir && (s.cwd === dir || s.cwd.startsWith(`${dir}/`)))
  return count(here) ?? count(all) ?? offered[0]?.agent
}

// after says what a start that failed ended in, and where to see it, on the
// computer it started on, where the page still works with it: the pane of
// an agent that shows no session yet, which holds its prompt; the session
// of one that started and whose prompt then failed, whose message holds the
// prompt when tmag refused to give it, and only then, since any other
// failure may follow its delivery.
export function after(
  c: Computer | undefined,
  e: unknown,
  prompt: string,
): { text: string; go?: Route; label?: string } {
  const doc = e instanceof Failure ? e.doc : undefined
  if (doc?.pane) {
    const pane = `${doc.pane.server}:${doc.pane.id}`
    if (!c) return { text: 'it shows no session yet, on a computer the page no longer works with.' }
    if (prompt) c.draftOf(pane).value = prompt
    return {
      text: 'it shows no session yet, and may ask something first.',
      go: { name: 'pane', at: c.name, pane },
      label: 'Open its pane',
    }
  }
  if (doc?.started) {
    if (!c) return { text: `It started, on a computer the page no longer works with. tmag says: ${explain(e)}` }
    const go: Route = { name: 'session', at: c.name, id: doc.started.id }
    const refused = refusal(e, 'send')
    if (!prompt) return { text: `It started. tmag says: ${explain(e)}`, go, label: 'Open it' }
    if (refused === undefined) {
      return {
        text: `It started, and whether it got the prompt is unknown: look at it before sending the prompt again. tmag says: ${explain(e)}`,
        go,
        label: 'Open it',
      }
    }
    const into = c.draftOf(doc.started.id)
    into.value = into.value ? `${into.value}\n\n${prompt}` : prompt
    return {
      text: `It started, but tmag did not give it your prompt, which waits in its message box: ${refused}`,
      go,
      label: 'Open it',
    }
  }
  return { text: outcome(e, 'start') }
}
