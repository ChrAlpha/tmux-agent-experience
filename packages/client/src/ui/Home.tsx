import './Home.css'
import type { ComponentChildren, VNode } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Computer } from '../computer'
import type { Place } from '../contract'
import { aparts, tilde, where } from '../places'
import { hash } from '../route'
import { bare, computers, type Entry, go, home, needs, projects, sections, title, waiting } from '../store'
import { Navigation } from './axiom'
import { Check, Computers, Down, Plus } from './icons'
import { Button, IconButton } from './kit/Button'
import { cls } from './kit/cls'
import { Placed } from './kit/Placed'
import { Masthead, Screen, useEdges } from './kit/Screen'
import { State } from './kit/State'
import { PaneRow, Row } from './Row'

// Home is every computer's sessions, as an inbox of what waits on the
// person, works and rests, or by the projects they run in; with the way to
// start another agent and to the computers this device works with.
// Where the person scrolled each view to, for as long as the page is open.
const scrolled: Record<string, number> = {}

// A view the person switches to comes in from the side it sits on, as a
// pivot's does.
const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)')

export function Home() {
  const view = home.value
  // Coming back to a view, the person finds it where they left it.
  const main = useRef<HTMLElement>(null)
  const shown = useRef(view)
  useEdges(main)
  // biome-ignore lint/correctness/useExhaustiveDependencies: a view the person switches to is scrolled where they left it
  useLayoutEffect(() => {
    const el = main.current
    if (!el) return
    el.scrollTop = scrolled[view] ?? 0
    if (shown.current === view) return
    shown.current = view
    if (!still || still.matches) return
    el.animate(
      [
        { opacity: 0, transform: `translateX(${view === 'projects' ? 40 : -40}px)` },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 367, easing: 'cubic-bezier(0.1, 0.9, 0.2, 1)' },
    )
  }, [view])
  const all = computers.value
  const loaded = all.every((c) => c.loaded.value)
  // Until each computer answers or says why not, the sessions are still to come.
  const coming = all.some((c) => !c.loaded.value && !c.problem.value)
  const known = all.some((c) => c.view.value.sessions.size) || bare.value.length > 0
  const starts = all.some((c) => c.can('start'))
  const health = all.some((c) => c.problem.value || c.outdated.value) ? 'bad' : loaded ? '' : 'wait'
  const asks = sections.value.waits.some((e) => e.s.state === 'blocked')
  return (
    <Screen
      class="home"
      header={
        <Masthead
          actions={
            <>
              {starts && (
                <IconButton href={hash({ name: 'start', at: '' })} label="New agent">
                  <Plus />
                </IconButton>
              )}
              <IconButton href={hash({ name: 'settings' })} label="Computers" class={cls('health', health)}>
                <Computers />
              </IconButton>
            </>
          }
        >
          <h1 class="hidden">{view === 'inbox' ? 'Inbox' : 'Projects'}</h1>
          <nav aria-label="Sessions">
            <Navigation at={view === 'inbox' ? 0 : 1}>
              <ax-navigation-item default={view === 'inbox'}>
                <Tab to="inbox" current={view}>
                  Inbox
                  {waiting.value > 0 && <span class={cls('badge', !asks && 'ended')}>{waiting.value}</span>}
                </Tab>
              </ax-navigation-item>
              <ax-navigation-item default={view === 'projects'}>
                <Tab to="projects" current={view}>
                  Projects
                </Tab>
              </ax-navigation-item>
            </Navigation>
          </nav>
        </Masthead>
      }
    >
      <main
        class="scroll"
        ref={main}
        onScroll={(e) => {
          scrolled[view] = e.currentTarget.scrollTop
        }}
      >
        {!known && coming ? (
          <Skeleton />
        ) : !known && !loaded ? (
          <State kind="error" title="No computer answers">
            The notice above says why. The page keeps trying.
          </State>
        ) : view === 'inbox' ? (
          <Inbox starts={starts} />
        ) : (
          <Projects starts={starts} />
        )}
      </main>
    </Screen>
  )
}

function Tab({ to, current, children }: { to: 'inbox' | 'projects'; current: string; children: ComponentChildren }) {
  return (
    <a
      class="pivot"
      href={hash({ name: to })}
      aria-current={to === current ? 'page' : undefined}
      onClick={(e) => {
        // Switching views takes no entry of its own: back leaves the sessions.
        e.preventDefault()
        go({ name: to }, { replace: true })
      }}
    >
      {children}
    </a>
  )
}

function Skeleton() {
  return (
    <ul class="rows" aria-busy="true" aria-label="Reading sessions">
      {[0, 1, 2].map((i) => (
        <li key={i} class="row skeleton">
          <span class="bone" />
          <span class="bone short" />
        </li>
      ))}
    </ul>
  )
}

// How many rows of idle sessions show before the rest fold away.
const shownIdle = 5

// Section is a part of the inbox: its name, how many rows it holds, and
// its rows, those past fold folded away until the person shows them.
function Section({ label, rows, fold = 0 }: { label: string; rows: VNode[]; fold?: number }) {
  const [open, setOpen] = useState(false)
  if (!rows.length) return null
  const folds = fold > 0 && rows.length > fold + 1 && !open
  return (
    <section class="section" aria-label={label}>
      <h2 class="section-head">
        {label} <span class="count">{rows.length}</span>
      </h2>
      <ul class="rows">{folds ? rows.slice(0, fold) : rows}</ul>
      {folds && (
        <button class="more-rows" type="button" onClick={() => setOpen(true)}>
          {rows.length - fold} more
          <Down />
        </button>
      )}
    </section>
  )
}

// Empty says that no agent runs, which the page knows only once every
// computer said what runs there: no session, and no pane whose agent shows
// none yet.
function Empty({ starts }: { starts: boolean }) {
  if (!computers.value.every((c) => c.live.value && c.loaded.value)) return null
  return (
    <State
      class="first"
      title="No agent is running"
      action={
        starts && (
          <Button kind="filled" href={hash({ name: 'start', at: '' })}>
            New agent
          </Button>
        )
      }
    >
      Start one here or in tmux, and it shows up as soon as tmag sees it.
    </State>
  )
}

function Inbox({ starts }: { starts: boolean }) {
  const { waits, works, rest } = sections.value
  const panes = bare.value
  // Nothing waits only where every computer says so.
  const heard = computers.value.every((c) => c.live.value && c.loaded.value)
  if (!waits.length && !works.length && !rest.length && !panes.length) {
    // With no agent running, the places agents ran in lately are where the
    // person starts again.
    return (
      <>
        <Empty starts={starts} />
        <Recent busy={new Set()} />
      </>
    )
  }
  const rows = (entries: Entry[]) => entries.map((e) => <Row key={`${e.c.name}/${e.s.agent}/${e.s.id}`} e={e} />)
  return (
    <>
      {!waits.length && heard && (
        <p class="clear">
          <Check />
          Nothing waits on you.
        </p>
      )}
      <Section label="Needs you" rows={rows(waits)} />
      <Section label="Working" rows={rows(works)} />
      <Section
        label="No session yet"
        rows={panes.map((b) => <PaneRow key={`${b.c.name}/${b.p.server}/${b.p.id}`} b={b} />)}
      />
      <Section label="Idle" rows={rows(rest)} fold={shownIdle} />
    </>
  )
}

// Projects are the sessions by the project they run in, with the panes
// whose agents show no session yet, each with the way to start another
// agent there; then the places sessions ran in lately that none runs in
// now.
function Projects({ starts }: { starts: boolean }) {
  const all = projects.value
  const several = computers.value.length > 1
  const busy = new Set(all.map((p) => `${p.c.name}\u0000${p.where.root}`))
  if (!all.length && !computers.value.some((c) => idle(c, busy).length)) return <Empty starts={starts} />
  return (
    <>
      {all.map((p) => {
        const waits = p.entries.filter(needs)
        return (
          <section key={p.key} class="project" aria-label={p.where.name}>
            <div class="project-head">
              <div class="what">
                <h2 class="name">
                  {p.where.name}
                  {waits.length > 0 && (
                    <span class={cls('badge', !waits.some((e) => e.s.state === 'blocked') && 'ended')}>
                      {waits.length}
                    </span>
                  )}
                </h2>
                <div class="meta">
                  <span class="path">
                    <bdi>{tilde(p.where.root, p.c.places.value.value?.home)}</bdi>
                  </span>
                  {several && <span class="on">{title(p.c)}</span>}
                </div>
              </div>
              {starts && p.c.can('start') && p.where.root.startsWith('/') && (
                <IconButton
                  href={hash({ name: 'start', at: p.c.name, dir: p.where.root })}
                  label={`New agent in ${p.where.name}`}
                >
                  <Plus />
                </IconButton>
              )}
            </div>
            <ul class="rows">
              {p.entries.map((e) => (
                <Row key={`${e.c.name}/${e.s.agent}/${e.s.id}`} e={e} in />
              ))}
              {p.panes.map((b) => (
                <PaneRow key={`${b.c.name}/${b.p.server}/${b.p.id}`} b={b} in />
              ))}
            </ul>
          </section>
        )
      })}
      <Recent busy={busy} />
    </>
  )
}

// Recent is the places agents ran in lately that no project with sessions
// holds now, a row each that starts an agent there, its computer at the
// end of its line where the page works with several.
function Recent({ busy }: { busy: Set<string> }) {
  const several = computers.value.length > 1
  const recent = computers.value.flatMap((c) => idle(c, busy))
  if (!recent.length) return null
  const paths = recent.map(({ c, place }) => tilde(place.dir, c.places.value.value?.home))
  const ends = aparts(recent.map(({ w }, i) => ({ name: w.name, path: paths[i] ?? '' })))
  return (
    <section class="section recent-places" aria-label="Recent">
      <h2 class="section-head">Recent</h2>
      <ul class="list">
        {recent.map(({ c, place, w }, i) => {
          const path = paths[i] ?? place.dir
          return (
            <li key={`${c.name}/${place.dir}`}>
              <a
                class="folder placed"
                href={hash({ name: 'start', at: c.name, dir: place.dir })}
                aria-label={`${w.name}: new agent in ${path}${w.branch ? `, ${w.branch}` : ''}${several ? ` on ${title(c)}` : ''}`}
              >
                <Placed w={w} path={path} apart={ends.get(i)}>
                  {several && <span class="on">{title(c)}</span>}
                </Placed>
              </a>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

// idle is the places a computer's sessions ran in lately that no project
// with sessions holds now, the latest of each of a project's worktrees.
function idle(c: Computer, busy: Set<string>): { c: Computer; place: Place; w: ReturnType<typeof where> }[] {
  if (!c.can('start')) return []
  const seen = new Set<string>()
  return (c.places.value.value?.recent ?? []).flatMap((place) => {
    const w = where(place.dir, place.repo)
    const key = place.repo?.top ?? place.dir
    if (busy.has(`${c.name}\u0000${w.root}`) || seen.has(key)) return []
    seen.add(key)
    return [{ c, place, w }]
  })
}
