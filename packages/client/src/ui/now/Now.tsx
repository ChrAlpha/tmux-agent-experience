import './now.css'
import { type Signal, signal } from '@preact/signals'
import type { ComponentChildren, FunctionComponent, VNode } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import type { Computer } from '../../computer'
import { aparts, tilde } from '../../places'
import { hash, parse } from '../../route'
import {
  bare,
  computers,
  entries,
  glyph,
  go,
  type Left,
  type Project,
  projects,
  recent,
  reviewing,
  route,
  title,
  waits,
} from '../../store'
import { asOf } from '../../view'
import { wide } from '../frame'
import { along, useKeys } from '../keys'
import { Button, IconButton } from '../kit/Button'
import { cls } from '../kit/cls'
import { Fold } from '../kit/Fold'
import { useFlip } from '../kit/flip'
import { Glyph } from '../kit/Glyph'
import { Icon } from '../kit/Icon'
import { Island } from '../kit/Island'
import { Item, Pop } from '../kit/Pop'
import { Page, Stage } from '../shell/Frame'
import { byState, byTeam, type Grouping, groupings, thread } from './groups'
import { leftBy, opened, PaneRow, PlaceRow, ranAgo, SessionRow } from './rows'

export { PlaceView } from './Place'

// Now is every computer's sessions as one list: first what waits on the
// person, in the order tmag jump goes to it; then the rest, by state (what
// works, and what rests, folded), by project, by team or by computer; then
// the places agents left, where the person starts one again. Beside a
// stage, it is a column with its head; on a phone, the first page, with the
// way to review what waits at its foot.

/** How the list groups what does not wait on the person. */
const grouping = signal<Grouping>('state')
/** Whether the list shows the sessions that rest. */
const idleShown = signal(false)
/** Whether the list shows every place agents left, past the first few. */
const leftShown = signal(false)

// Where the person scrolled the phone's list to, for as long as the page is
// open: coming back to it, they find it where they left it.
let scrolled = 0

// How many places agents left show before the rest fold away.
const shownLeft = 5

/** What the page knows of the sessions so far, across computers. */
function known() {
  const all = computers.value
  return {
    // Some session or pane is there to list.
    any: entries.value.length > 0 || bare.value.length > 0,
    // Every computer answered, or said why not.
    loaded: all.every((c) => c.loaded.value),
    // A computer has yet to answer, with no word of why not.
    coming: all.some((c) => !c.loaded.value && !c.problem.value),
    // Every computer answers: only then does nothing wait, or run.
    heard: all.every((c) => c.live.value && c.loaded.value),
    starts: all.some((c) => c.can('start')),
  }
}

// step goes down or up the rows the list shows, not those a part that
// folds away holds as it goes: beside what the person opened, to the next
// row's view in its place, which back then skips, as the way on does; on a
// phone, to the next row, which Enter opens. The row it goes to takes the
// focus, which brings it into sight.
function step(list: HTMLElement | null, by: 1 | -1) {
  const rows = [...(list?.querySelectorAll<HTMLAnchorElement>('li.row a.row-link:not([inert] *)') ?? [])]
  const opened = rows.findIndex((a) => a.getAttribute('aria-current') === 'page')
  const from = wide.value && opened >= 0 ? opened : rows.indexOf(document.activeElement as HTMLAnchorElement)
  const to = rows[along(rows.length, from, by)]
  if (!to) return
  to.focus()
  if (wide.value) go(parse(to.getAttribute('href') ?? ''), { replace: opened >= 0 })
}

/** The head of the list beside the stage: its title, how it groups, starting an agent. */
export function NowHead() {
  return (
    <div class="d-list-head">
      <h2 class="dl-title">Now</h2>
      <Grouped />
      <span class="sp" />
      {known().starts && (
        <IconButton
          icon="plus"
          label="Start an agent"
          title="Start an agent (c)"
          onClick={() => go({ name: 'start', at: '' })}
        />
      )}
    </div>
  )
}

/** What the list beside the stage lists, as it groups it. */
export function NowBody() {
  const list = useRef<HTMLDivElement>(null)
  useKeys({ j: () => step(list.current, 1), k: () => step(list.current, -1) })
  // What the person opens from elsewhere, as the way on goes, comes into sight.
  const at = route.value
  // biome-ignore lint/correctness/useExhaustiveDependencies: what the route opens is what to bring into sight
  useLayoutEffect(() => {
    list.current?.querySelector('a.row-link[aria-current="page"]:not([inert] *)')?.scrollIntoView({ block: 'nearest' })
  }, [at])
  return (
    <div class="d-list-body" ref={list}>
      <Lists />
    </div>
  )
}

/** The phone's first page: what waits, what works, what rests, the places agents left. */
export function NowPage() {
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = scrolled
  }, [])
  useKeys({ j: () => step(body.current, 1), k: () => step(body.current, -1) })
  const k = known()
  return (
    <Page
      large
      title="Now"
      sub={<Grouped />}
      actions={
        <>
          <Reach />
          {k.starts && <IconButton icon="plus" label="Start an agent" onClick={() => go({ name: 'start', at: '' })} />}
        </>
      }
      bottom={foot(k)}
    >
      <div
        class="p-body p-now"
        ref={body}
        onScroll={(e) => {
          scrolled = e.currentTarget.scrollTop
        }}
      >
        <Lists />
      </div>
    </Page>
  )
}

// foot is what the phone's list holds at its foot: the way to review what
// waits, one after another; with no agent running, the way to start one;
// else that nothing waits, once every computer says so.
function foot(k: ReturnType<typeof known>): ComponentChildren {
  const first = waits.value[0]
  if (first)
    return (
      <Island>
        <Button
          kind="primary"
          block
          onClick={() => {
            reviewing.value = true
            go({ name: 'session', at: first.c.name, id: first.s.id })
          }}
        >
          Review {waits.value.length}
          <Icon name="down" size="sm" />
        </Button>
      </Island>
    )
  if (!k.heard) return null
  if (!k.any && k.starts)
    return (
      <Island>
        <Button kind="primary" block icon="plus" onClick={() => go({ name: 'start', at: '' })}>
          Start
        </Button>
      </Island>
    )
  return (
    <Island>
      <Button kind="secondary" block disabled>
        Nothing waits on you.
      </Button>
    </Island>
  )
}

// Grouped is the way to choose how the list groups: a quiet control beside
// the list's title, a chip beside the phone's.
function Grouped() {
  const label = groupings[grouping.value]
  const desk = wide.value
  return (
    <Pop
      label="Group by"
      anchor={(a) => (
        <button
          type="button"
          ref={a.ref}
          class={desk ? 'btn btn-plain btn-sm' : 'chip-btn'}
          aria-label={`Group by ${label}`}
          aria-expanded={a['aria-expanded']}
          aria-haspopup={a['aria-haspopup']}
          popovertarget={a.popovertarget}
        >
          {label}
          <Icon name="chev-d" size={desk ? 'sm' : 'xs'} />
        </button>
      )}
    >
      {(Object.keys(groupings) as Grouping[]).map((g) => (
        <Item key={g} checked={g === grouping.value} onSelect={() => (grouping.value = g)}>
          {groupings[g]}
        </Item>
      ))}
    </Pop>
  )
}

/** Whether a computer has stopped answering, which the page then shows as it last heard. */
const silent = (c: Computer) => !c.live.value && !!c.problem.value

// Reach is the way to the computers on a phone, with how many answer of
// how many the page works with.
function Reach() {
  const all = computers.value
  const on = all.filter((c) => !silent(c)).length
  return (
    <a
      class={cls('p-dots', on < all.length && 'is-short')}
      href="#/settings"
      aria-label={`Computers, ${on} of ${all.length} answering`}
    >
      <Icon name="computer" size="sm" />
      <span class="num">{on === all.length ? all.length : `${on}/${all.length}`}</span>
    </a>
  )
}

// Sec is a section of the list: its name, what its head holds besides, how
// many rows it holds, its rows, and what follows them; where the person
// folds it, whether they show, which its whole head toggles, its chevron the
// one thing that changes there, and the rows that still show folded, under
// the head. Its head and its count move with the list (useFlip), by its tag,
// its name unless two sections may share one.
function Sec({
  label,
  tag = label,
  name,
  extra,
  count,
  shows,
  kept,
  more,
  children,
}: {
  label: string
  tag?: string
  name?: ComponentChildren
  extra?: ComponentChildren
  count: number
  shows?: Signal<boolean>
  kept?: VNode[]
  more?: ComponentChildren
  children: ComponentChildren
}) {
  const H = wide.value ? 'h3' : 'h2'
  const open = shows?.value ?? true
  const head = (
    <>
      <span class="sec-l">{name ?? label}</span>
      {shows && <Icon name="chev-r" size="sm" class="i-dim" />}
      {extra}
      <span class="sec-n num" data-face="count">
        {count}
      </span>
    </>
  )
  return (
    <section class="sec" aria-label={label}>
      <H class={cls('sec-h', shows && 'is-fold')} data-flip={`sec:${tag}`}>
        {shows ? (
          <button type="button" class="sec-t" aria-expanded={open} onClick={() => (shows.value = !open)}>
            {head}
          </button>
        ) : (
          head
        )}
      </H>
      {shows ? (
        <>
          {!open && !!kept?.length && <ul class="rows">{kept}</ul>}
          <Fold open={open}>
            <ul class="rows">{children}</ul>
          </Fold>
        </>
      ) : (
        <ul class="rows">{children}</ul>
      )}
      {more}
    </section>
  )
}

// Part is a section the list shows while it has rows: it grows in with its
// first and folds away once its last has gone. The section lists its rows
// itself, so one that goes leaves it at once, for the list to carry where it
// goes, while only its head folds away.
function Part({ shows, of: Of }: { shows: boolean; of: FunctionComponent }) {
  return (
    <Fold open={shows}>
      <Of />
    </Fold>
  )
}

// Lists is what the list shows, in the box its rows move in.
function Lists() {
  const box = useRef<HTMLDivElement>(null)
  useFlip(box)
  return (
    <div class="now-list" ref={box}>
      <Listed />
    </div>
  )
}

// Listed is what the list shows, as it groups it: until any computer
// answers, rows still to come; with none answering, why it shows nothing;
// with no agent running, that, and where the person may start one again.
function Listed() {
  const k = known()
  if (!k.any) {
    if (k.coming) return <Skeleton />
    if (!k.loaded)
      return (
        <div class="empty">
          <p class="empty-t">No computer answers</p>
          <p class="empty-s">The notice above says why. The page keeps trying.</p>
        </div>
      )
    return (
      <>
        {k.heard && <Empty starts={k.starts} />}
        <LeftBehind />
      </>
    )
  }
  const g = grouping.value
  return (
    <>
      <NeedsYou />
      {g === 'state' ? <ByState /> : g === 'project' ? <ByProject /> : g === 'team' ? <ByTeam /> : <ByComputer />}
      <LeftBehind />
    </>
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

// Empty says that no agent runs, which the page knows only once every
// computer said what runs there: no session, and no pane whose agent shows
// none yet.
function Empty({ starts }: { starts: boolean }) {
  const desk = wide.value
  const places = recent.value.length > 0
  return (
    <div class="empty" data-flip="empty">
      <p class="empty-t">Nothing running.</p>
      <p class="empty-s">
        {places
          ? 'Pick up where an agent left off'
          : 'Start one here or in tmux, and it shows up as soon as tmag sees it'}
        {starts && places && (
          <>
            , or start one
            {desk && (
              <>
                {' '}
                with <kbd>c</kbd>
              </>
            )}
          </>
        )}
        .
      </p>
    </div>
  )
}

const key = (e: { c: Computer; s: { agent: string; id: string } }) => `${e.c.name}/${e.s.agent}/${e.s.id}`
const paneKey = (b: { c: Computer; p: { server: string; id: string } }) => `${b.c.name}/${b.p.server}/${b.p.id}`

/** What waits on the person, in the order tmag jump goes to it. */
function NeedsYou() {
  return <Part shows={waits.value.length > 0} of={Waiting} />
}

function Waiting() {
  const all = waits.value
  return (
    <Sec label="Needs you" count={all.length}>
      {all.map((e) => (
        <SessionRow key={key(e)} e={e} />
      ))}
    </Sec>
  )
}

/** The sessions that do not wait on the person, in the order their projects list them, and the panes of agents that show no session yet. */
const rest = () => {
  const ps = projects.value
  return { rows: ps.flatMap((p) => p.rows.map((r) => r.e)), panes: ps.flatMap((p) => p.panes) }
}

/** What does not wait on the person by state, and the panes of agents that show no session yet. */
const states = () => {
  const { rows, panes } = rest()
  return { ...byState(rows, glyph), panes }
}

// ByState lists what works, quiet and starting agents among it, then what
// rests, folded until the person shows it; in each, a session right after
// the session that started it, set in.
function ByState() {
  const { working, idle, panes } = states()
  return (
    <>
      <Part shows={working.length + panes.length > 0} of={Working} />
      <Part shows={idle.length > 0} of={Resting} />
    </>
  )
}

function Working() {
  const { working, panes } = states()
  return (
    <Sec label="Working" count={working.length + panes.length}>
      {working.map(({ e, inset }) => (
        <SessionRow key={key(e)} e={e} inset={inset} />
      ))}
      {panes.map((b) => (
        <PaneRow key={paneKey(b)} b={b} />
      ))}
    </Sec>
  )
}

// Resting is what rests. Folded, it still shows the session the person
// opened, under its head: a turn that ended unseen comes here as they open
// it, and stays where they look.
function Resting() {
  const { idle } = states()
  return (
    <Sec
      label="Idle"
      count={idle.length}
      shows={idleShown}
      kept={idle.filter(({ e }) => opened(e)).map(({ e }) => <SessionRow key={key(e)} e={e} />)}
    >
      {idle.map(({ e, inset }) => (
        <SessionRow key={key(e)} e={e} inset={inset} />
      ))}
    </Sec>
  )
}

// ByProject lists each project's sessions that do not wait on the person,
// each right after the session that started it, then its agents that show
// no session yet, with the way to start another agent there and, where the
// page works with several computers, which computer it is on.
function ByProject() {
  const several = computers.value.length > 1
  return (
    <>
      {projects.value.map((p) => (
        <Sec
          key={p.key}
          label={p.where.name}
          tag={`p:${p.key}`}
          count={p.rows.length + p.panes.length}
          extra={
            <>
              {several && <span class="sec-on">{title(p.c)}</span>}
              <StartIn p={p} />
            </>
          }
        >
          {p.rows.map(({ e, inset }) => (
            <SessionRow key={key(e)} e={e} inProject inset={inset} />
          ))}
          {p.panes.map((b) => (
            <PaneRow key={paneKey(b)} b={b} inProject />
          ))}
        </Sec>
      ))}
    </>
  )
}

function StartIn({ p }: { p: Project }) {
  if (!p.c.can('start') || !p.where.root.startsWith('/')) return null
  return (
    <a
      class="sec-plus"
      href={hash({ name: 'start', at: p.c.name, dir: p.where.root })}
      aria-label={`New agent in ${p.where.name}`}
      title={`Start an agent in ${tilde(p.where.root, p.c.places.value.value?.home)}`}
    >
      <Icon name="plus" size="sm" />
    </a>
  )
}

/** What does not wait on the person in teams and on its own, and the panes of agents that show no session yet. */
const teamed = () => {
  const { rows, panes } = rest()
  return { ...byTeam(rows), panes }
}

// ByTeam lists each session that started others with them right after it,
// set in, and after one another; then the sessions on their own, with the
// panes of agents that show no session yet.
function ByTeam() {
  const { teams, alone, panes } = teamed()
  return (
    <>
      <Part shows={teams.length > 0} of={Teams} />
      <Part shows={alone.length + panes.length > 0} of={Alone} />
    </>
  )
}

function Teams() {
  const { teams } = teamed()
  return (
    <Sec label="Teams" count={teams.length}>
      {teams.flat().map(({ e, inset }) => (
        <SessionRow key={key(e)} e={e} inset={inset} />
      ))}
    </Sec>
  )
}

function Alone() {
  const { alone, panes } = teamed()
  return (
    <Sec label="On their own" count={alone.length + panes.length}>
      {alone.map((e) => (
        <SessionRow key={key(e)} e={e} />
      ))}
      {panes.map((b) => (
        <PaneRow key={paneKey(b)} b={b} />
      ))}
    </Sec>
  )
}

// ByComputer lists each computer the page works with, whether it answers,
// as of when it last did where it does not, and its sessions that do not
// wait on the person, each right after the session that started it, set
// in, and its panes.
function ByComputer() {
  const { rows, panes } = rest()
  return (
    <>
      {computers.value.map((c) => {
        const mine = thread(rows.filter((e) => e.c === c))
        const its = panes.filter((b) => b.c === c)
        const off = silent(c)
        const version = c.info.value?.version
        const health = off
          ? `not answering${c.heard.value ? ` · ${asOf(c.heard.value)}` : ''}`
          : c.outdated.value
            ? `tmag ${c.outdated.value}, too old`
            : version && `tmag ${version}`
        return (
          <Sec
            key={c.name}
            label={title(c)}
            tag={`c:${c.name}`}
            name={
              <>
                <span class={cls('hdot', off && 'is-off')} aria-hidden="true" />
                {title(c)}
              </>
            }
            extra={health && <span class={cls('sec-health', off && 'is-off')}>{health}</span>}
            count={mine.length + its.length}
          >
            {mine.map(({ e, inset }) => (
              <SessionRow key={key(e)} e={e} inset={inset} />
            ))}
            {its.map((b) => (
              <PaneRow key={paneKey(b)} b={b} />
            ))}
          </Sec>
        )
      })}
    </>
  )
}

/** The places agents ran in lately where none runs now. */
function LeftBehind() {
  return <Part shows={recent.value.length > 0} of={Places} />
}

// Places is the places agents ran in lately where none runs now, one per
// work tree, latest first, the first few shown and the rest folded until
// the person shows them; where places name alike, each shows the part of
// its path that tells it apart.
function Places() {
  const all = recent.value
  const paths = all.map(({ c, place }) => tilde(place.dir, c.places.value.value?.home))
  const ends = aparts(all.map(({ w }, i) => ({ name: w.name, path: paths[i] ?? '' })))
  const rows = all.map((l, i) => <PlaceRow key={`${l.c.name}/${l.place.dir}`} l={l} apart={ends.get(i)} />)
  const folds = all.length > shownLeft + 1
  return (
    <Sec
      label="Left behind"
      count={all.length}
      more={
        folds && (
          <>
            <Fold open={leftShown.value}>
              <ul class="rows">{rows.slice(shownLeft)}</ul>
            </Fold>
            <Fold open={!leftShown.value}>
              <ul class="rows">
                <li class="row-more-item" data-flip="more">
                  <button type="button" class="row-link row-more" onClick={() => (leftShown.value = true)}>
                    <span class="row-g" />
                    <span class="row-title">{all.length - shownLeft} more</span>
                    <Icon name="chev-d" size="sm" class="i-dim" />
                  </button>
                </li>
              </ul>
            </Fold>
          </>
        )
      }
    >
      {folds ? rows.slice(0, shownLeft) : rows}
    </Sec>
  )
}

// fresh is the place agents left latest with work not committed, where the
// page read what it left: where the person may pick up on an empty morning.
function fresh(): { l: Left; n: number } | undefined {
  for (const l of recent.value) {
    const left = leftBy(l)
    if (left?.n) return { l, n: left.n }
  }
  return undefined
}

/** The stage beside the list before the person opens anything. */
export function StageEmpty() {
  const k = known()
  const start = k.starts && (
    <Button kind="primary" icon="plus" kbd="c" onClick={() => go({ name: 'start', at: '' })}>
      Start an agent
    </Button>
  )
  let body: ComponentChildren = null
  if (!k.any && k.heard) {
    const pick = fresh()
    body = pick ? (
      <>
        <span class="se-mark">
          <Glyph kind="place" label={false} />
        </span>
        <p class="se-t">Nothing running</p>
        <p class="se-s">
          <b>{pick.l.w.name}</b>
          {pick.l.w.branch && (
            <>
              {' '}
              · <span class="mono">{pick.l.w.branch}</span>
            </>
          )}{' '}
          has {pick.n} uncommitted change{pick.n === 1 ? '' : 's'} from {ranAgo(pick.l.place.at)}.
        </p>
        <div class="se-acts">
          <Button onClick={() => go({ name: 'place', at: pick.l.c.name, dir: pick.l.place.dir })}>
            Open {pick.l.w.name}
          </Button>
          {start}
        </div>
      </>
    ) : (
      <>
        <span class="se-mark">
          <Glyph kind="idle" label={false} />
        </span>
        <p class="se-t">Nothing running</p>
        <p class="se-s">{k.starts ? 'Start an agent to begin.' : 'Agents tmag sees show up here.'}</p>
        {start}
      </>
    )
  } else if (k.any) {
    const n = waits.value.length
    body = (
      <>
        <span class="se-mark">
          <Glyph kind="idle" label={false} />
        </span>
        <p class="se-t">{n ? 'Nothing open' : k.heard ? 'Nothing waits on you.' : 'Nothing open'}</p>
        <p class="se-s">
          {n ? (
            <>
              Press <kbd>n</kbd> for the next that needs you.
            </>
          ) : (
            'Open a session from the list, or start another agent.'
          )}
        </p>
        {start}
      </>
    )
  }
  return (
    <Stage head={<span class="sp" />}>
      <div class="stage-empty">{body}</div>
    </Stage>
  )
}
