import './Home.css'
import type { VNode } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { treeOf } from '../attention'
import { aparts, tilde } from '../places'
import { hash, parse } from '../route'
import {
  bare,
  computers,
  entries,
  go,
  type Left,
  now,
  type Project,
  projects,
  recent,
  title,
  waiting,
  waits,
} from '../store'
import { ago } from '../view'
import { Check, Computers, Down, Plus } from './icons'
import { along, useKeys } from './keys'
import { Button, IconButton } from './kit/Button'
import { cls } from './kit/cls'
import { Placed } from './kit/Placed'
import { Masthead, Screen, useEdges } from './kit/Screen'
import { State } from './kit/State'
import { PaneRow, Row } from './Row'
import { wide } from './wide'

// Home is every computer's sessions, as one inbox: first what waits on the
// person, in the order it came; then each project's other sessions, each
// after the session that started it, with the agents that show no session
// yet; then the places agents left, where the person starts one again;
// with the way to start another agent and to the computers this device
// works with.

// Where the person scrolled the inbox to, for as long as the page is open.
let scrolled = 0

// step goes down or up the rows of sessions and panes the list shows, as
// they show: beside what the person opened, to the next row's screen in its
// place, which back then skips, as the way on does; on a phone, to the next
// row, which Enter opens. The row it goes to takes the focus, which brings
// it into sight.
function step(list: HTMLElement | null, by: 1 | -1) {
  const rows = [...(list?.querySelectorAll<HTMLAnchorElement>('li.row a.row-link') ?? [])]
  const opened = rows.findIndex((a) => a.getAttribute('aria-current') === 'page')
  const from = wide.value && opened >= 0 ? opened : rows.indexOf(document.activeElement as HTMLAnchorElement)
  const to = rows[along(rows.length, from, by)]
  if (!to) return
  to.focus()
  if (wide.value) go(parse(to.getAttribute('href') ?? ''), { replace: opened >= 0 })
}

export function Home() {
  // Coming back to the inbox, the person finds it where they left it.
  const main = useRef<HTMLElement>(null)
  useEdges(main)
  useLayoutEffect(() => {
    if (main.current) main.current.scrollTop = scrolled
  }, [])
  useKeys({ j: () => step(main.current, 1), k: () => step(main.current, -1) })
  const all = computers.value
  const loaded = all.every((c) => c.loaded.value)
  // Until each computer answers or says why not, the sessions are still to come.
  const coming = all.some((c) => !c.loaded.value && !c.problem.value)
  const known = all.some((c) => c.view.value.sessions.size) || bare.value.length > 0
  const starts = all.some((c) => c.can('start'))
  const health = all.some((c) => c.problem.value || c.outdated.value) ? 'bad' : loaded ? '' : 'wait'
  const asks = waits.value.some((e) => e.s.state === 'blocked')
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
          <div class="inbox-head">
            <h1>Inbox</h1>
            {waiting.value > 0 && (
              <span class={cls('badge', !asks && 'ended')} title="Wait on you">
                {waiting.value}
              </span>
            )}
          </div>
        </Masthead>
      }
    >
      <main
        class="scroll"
        ref={main}
        onScroll={(e) => {
          scrolled = e.currentTarget.scrollTop
        }}
      >
        {!known && coming ? (
          <Skeleton />
        ) : !known && !loaded ? (
          <State kind="error" title="No computer answers">
            The notice above says why. The page keeps trying.
          </State>
        ) : (
          <Inbox starts={starts} />
        )}
      </main>
    </Screen>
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

// Section is a part of the inbox: its name, how many rows it holds, and
// its rows, of sessions or of places, those past fold folded away until
// the person shows them.
function Section({
  label,
  rows,
  fold = 0,
  places = false,
}: {
  label: string
  rows: VNode[]
  fold?: number
  places?: boolean
}) {
  const [open, setOpen] = useState(false)
  if (!rows.length) return null
  const folds = fold > 0 && rows.length > fold + 1 && !open
  return (
    <section class={cls('section', places && 'recent-places')} aria-label={label}>
      <h2 class="section-head">
        {label} <span class="count">{rows.length}</span>
      </h2>
      <ul class={places ? 'list' : 'rows'}>{folds ? rows.slice(0, fold) : rows}</ul>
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
  const list = waits.value
  // Nothing waits only where every computer says so.
  const heard = computers.value.every((c) => c.live.value && c.loaded.value)
  // With no agent running, the places agents ran in lately are where the
  // person starts again.
  if (!entries.value.length && !bare.value.length) {
    return (
      <>
        <Empty starts={starts} />
        <Recent />
      </>
    )
  }
  return (
    <>
      {!list.length && heard && (
        <p class="clear">
          <Check />
          Nothing waits on you.
        </p>
      )}
      <Section label="Needs you" rows={list.map((e) => <Row key={`${e.c.name}/${e.s.agent}/${e.s.id}`} e={e} />)} />
      {projects.value.map((p) => (
        <ProjectRows key={p.key} p={p} starts={starts} />
      ))}
      <Recent />
    </>
  )
}

// ProjectRows is a project: its name, how many of its sessions wait on the
// person, where it is and on which computer, the way to start another
// agent there, and its sessions that do not wait on the person, each right
// after the session that started it, then its agents that show no session
// yet.
function ProjectRows({ p, starts }: { p: Project; starts: boolean }) {
  const several = computers.value.length > 1
  return (
    <section class="project" aria-label={p.where.name}>
      <div class="project-head">
        <div class="what">
          <h2 class="name">
            {p.where.name}
            {p.waits.length > 0 && (
              <span class={cls('badge', !p.waits.some((e) => e.s.state === 'blocked') && 'ended')}>
                {p.waits.length}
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
        {p.rows.map(({ e, inset }) => (
          <Row key={`${e.c.name}/${e.s.agent}/${e.s.id}`} e={e} in inset={inset} />
        ))}
        {p.panes.map((b) => (
          <PaneRow key={`${b.c.name}/${b.p.server}/${b.p.id}`} b={b} in />
        ))}
      </ul>
    </section>
  )
}

// How many places agents left show before the rest fold away.
const shownLeft = 5

// Recent is the places agents ran in lately where none runs now, one per
// work tree, each a row that starts an agent there: when one last ran
// there, what it left not committed, and its computer at the end of its
// line where the page works with several.
function Recent() {
  const all = recent.value
  if (!all.length) return null
  const several = computers.value.length > 1
  const paths = all.map(({ c, place }) => tilde(place.dir, c.places.value.value?.home))
  const ends = aparts(all.map(({ w }, i) => ({ name: w.name, path: paths[i] ?? '' })))
  return (
    <Section
      label="Recent"
      places
      fold={shownLeft}
      rows={all.map((l, i) => (
        <LeftRow
          key={`${l.c.name}/${l.place.dir}`}
          l={l}
          path={paths[i] ?? l.place.dir}
          apart={ends.get(i)}
          several={several}
        />
      ))}
    />
  )
}

// LeftRow is a place agents left: it reads what the place's work tree
// changed when it shows, and again as the places are read anew, which
// loadLeft reads only when tmag names a later time an agent ran there or
// the last read failed; and says how many files tracked there changed and
// were not committed, as work an agent left half done; files it never
// added are left out, as what a check or a probe left beside the work.
// Only a read for the time an agent last ran there says anything: one for
// an earlier time, while the next is on its way or failed, says nothing.
function LeftRow({ l, path, apart, several }: { l: Left; path: string; apart?: string; several: boolean }) {
  const { c, place, w } = l
  const tree = treeOf(place)
  const repo = !!place.repo
  const listed = c.places.value.began
  // biome-ignore lint/correctness/useExhaustiveDependencies: each read of the places is a chance to read a failed place again
  useEffect(() => {
    if (c.can('changes') && repo) c.loadLeft(tree, place.at)
  }, [c, tree, place.at, repo, listed])
  const read = place.repo ? c.leftOf(tree).value.value : undefined
  const changes = read?.at === place.at ? read.changes : undefined
  const n = changes?.files.filter((f) => f.status !== '??').length ?? 0
  const note =
    changes && n > 0
      ? `${n}${changes.truncated ? '+' : ''} changed file${n === 1 && !changes.truncated ? '' : 's'} not committed`
      : ''
  const ran = ago(place.at, now.value)
  return (
    <li>
      <a
        class="folder placed"
        href={hash({ name: 'start', at: c.name, dir: place.dir })}
        aria-label={`${w.name}: new agent in ${path}${w.branch ? `, ${w.branch}` : ''}${note ? `, ${note}` : ''}${several ? ` on ${title(c)}` : ''}`}
      >
        <Placed w={w} path={path} apart={apart} note={note}>
          <span class="when">{ran === 'now' ? 'now' : `${ran} ago`}</span>
          {several && <span class="on">{title(c)}</span>}
        </Placed>
      </a>
    </li>
  )
}
