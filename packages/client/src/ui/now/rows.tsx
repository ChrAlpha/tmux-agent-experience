import { type ComponentChildren, Fragment } from 'preact'
import { useEffect } from 'preact/hooks'
import { treeOf } from '../../attention'
import type { Session, Turn } from '../../contract'
import { snippet, tilde, unprompted, type Where } from '../../places'
import { hash, type Route } from '../../route'
import {
  type Bare,
  called,
  computers,
  type Entry,
  glyph,
  type Left,
  labelOf,
  now,
  paneLabel,
  paneWhere,
  route,
  title,
  whereIs,
} from '../../store'
import { agentName, ago, clock, failure, helpers, run, status, step, ties, unwritten } from '../../view'
import { cls } from '../kit/cls'
import { Glyph } from '../kit/Glyph'
import { Icon } from '../kit/Icon'

// The rows of the list: a session, a pane whose agent shows no session yet,
// and a place agents left. Each is one link, its glyph, a title over a line
// of what else says most of it, and how long ago; a row of a computer that
// stopped answering dims and keeps the time the page last heard from it.

/** Whether the route shows what a row opens. */
const opens = (r: Route, to: Route) => hash(r) === hash(to)

// current is the last turn read when it is the turn tmag reports the session
// in, or tmag names none.
const current = (s: Session, last: Turn | null): Turn | null => (last && (!s.turn || last.id === s.turn) ? last : null)

// useLast reads a session's last turn for the list as its state or turn
// changes, and again every second, three times, while the transcript does
// not show yet the turn tmag reports, or the reply to it once it ended, as
// Claude Code may write after its Stop hook.
function useLast({ c, s }: Entry): Turn | null | undefined {
  const at = `${s.state}/${s.kind}/${s.turn}`
  const last = c.latest(s.id)
  const late = !!s.turn && last !== undefined && (!current(s, last) || (!!last && unwritten(s, [last])))
  useEffect(() => {
    if (c.can('read')) c.loadLast(s.id, at)
  }, [c, s.id, at])
  useEffect(() => {
    if (!late || !c.can('read')) return
    let n = 0
    const again = setInterval(() => {
      if (++n > 3) clearInterval(again)
      else c.loadLast(s.id, `${at}/${n}`)
    }, 1000)
    return () => clearInterval(again)
  }, [c, s.id, at, late])
  return last
}

// asked is the first line of what a turn was asked, without the line tmag
// writes over an agent's prompt, as plain text.
function asked(t: Turn | null | undefined): string {
  const text = unprompted(t?.prompts[0]?.text ?? '')
  const line = text.split('\n').find((l) => l.trim()) ?? ''
  return snippet(line, 160)
}

// The parts of a row's second line, apart by a middle dot, with spaces that
// keep its words apart for whatever reads them.
export function Meta({
  parts,
  class: name = 'row-meta',
}: {
  parts: (ComponentChildren | false | null | undefined | '')[]
  class?: string
}) {
  const shown = parts.filter((p) => p !== false && p !== null && p !== undefined && p !== '')
  return (
    <span class={name}>
      {shown.map((p, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a line's parts keep their places
        <Fragment key={i}>
          {i > 0 && (
            <>
              {' '}
              <span class="dot">·</span>{' '}
            </>
          )}
          {p}
        </Fragment>
      ))}
    </span>
  )
}

// Tag is an agent by the program the person runs, which names it by its
// makers' name to assistive technology and in its title.
export function Tag({ agent }: { agent: string }) {
  const name = agentName(agent)
  if (name === agent) return <span class="tag">{agent}</span>
  return (
    <span class="tag" title={name}>
      <span aria-hidden="true">{agent}</span>
      <span class="hidden">{name}</span>
    </span>
  )
}

// spot says where in its project a session runs: the project and its
// branch, or only the branch where the title names the project already.
function spot(w: Where | undefined, named: boolean) {
  if (!w || (named && !w.branch)) return null
  return (
    <span key="spot">
      {!named && w.name}
      {!named && w.branch && <span class="slash">/</span>}
      {w.branch && <span class="br">{w.branch}</span>}
    </span>
  )
}

// When is how long ago a row's time was, or, for a computer that stopped
// answering, when the page last heard from it, which it shows as of.
function When({ live, at, heard }: { live: boolean; at?: string; heard: number }) {
  if (live) return at ? <span class="row-time num">{ago(at, now.value)}</span> : <span class="row-time" />
  return (
    <span class="row-time num">
      {heard ? (
        <>
          <span class="hidden">as of </span>
          {clock(heard)}
        </>
      ) : (
        <span class="hidden">not answering</span>
      )}
    </span>
  )
}

// What a row says a session does, after where it runs: what it asks, as its
// requests say it; that its last turn failed, and why; that it finished;
// while it works, the call it has run for a minute or more, its subagents,
// or that it is quiet, which is a guess; else what it does, in words.
function doing(e: Entry): ComponentChildren[] {
  const { c, s } = e
  const g = glyph(e)
  if (g === 'blocked') {
    const open = s.requests.filter((r) => !c.decided.value.has(r.id))
    const r = open[0]
    if (!r) return [status(s)]
    if (open.length > 1) return [`${open.length} asks`]
    return [r.kind === 'plan' ? 'plan' : r.kind === 'question' ? 'question' : (r.tool ?? 'permission')]
  }
  if (g === 'failed' || (s.state === 'idle' && s.kind === 'error')) return ['failed', failure(s)]
  if (g === 'unseen') return ['finished']
  if (s.state !== 'working') return s.state === 'unknown' ? [status(s)] : []
  const at = step(c.view.value, s, c.pulse.value.value, c.live.value, now.value)
  const said = at ? (
    <span class={cls('step', at.kind)} title={at.kind === 'quiet' ? 'A guess: it may still be working' : undefined}>
      {at.text}
    </span>
  ) : (
    status(s)
  )
  return [said, at?.kind !== 'subagents' && helpers(s)]
}

/**
 * A session's row: named by the window's label the person or a start gave
 * it, else by what it says it works on, else by what its last turn was
 * asked, else by where it runs (its agent, in its project's section). A row
 * set under the session that started it says so only to what reads the
 * page aloud.
 */
export function SessionRow({
  e,
  inProject = false,
  inset = false,
}: {
  e: Entry
  inProject?: boolean
  inset?: boolean
}) {
  const { c, s } = e
  const last = useLast(e)
  const w = whereIs(e)
  const live = c.live.value
  const to: Route = { name: 'session', at: c.name, id: s.id }
  const open = opens(route.value, to)
  const view = c.view.value
  const works = s.state === 'working' ? run(c.pulse.value.value, s)?.title : undefined
  const told = labelOf(e) || works || asked(last)
  const name = told || (inProject ? agentName(s.agent) : (w?.name ?? s.id.slice(0, 8)))
  // A row set in stands under the session that started it, which says it.
  const all = ties(view, s).filter((t) => !inset || t.text !== 'started by')
  const tie = all[0]
  const alike = tie ? all.filter((t) => t.text === tie.text).length - 1 : 0
  const by = inset ? ties(view, s).find((t) => t.text === 'started by') : undefined
  const several = computers.value.length > 1
  const g = glyph(e)
  return (
    <li class={cls('row', inset && 'inset')} data-glyph={g}>
      <a
        class={cls('row-link', open && 'is-sel', !live && 'is-off')}
        href={hash(to)}
        aria-current={open ? 'page' : undefined}
        data-depth={inset ? 1 : undefined}
      >
        {inset && <span class="thread" aria-hidden="true" />}
        <span class="row-g">
          <Glyph kind={g} />
        </span>
        <span class="row-main">
          <span class="row-title">{name}</span>
          <Meta
            parts={[
              by && <span class="hidden">started by {called(c, by.s, s)}</span>,
              !(inProject && !told) && <Tag agent={s.agent} />,
              spot(w, inProject || !told),
              ...doing(e),
              tie && `${tie.text} ${called(c, tie.s, s)}${alike ? ` +${alike}` : ''}`,
              several && !inProject && title(c),
            ]}
          />
        </span>
        <When live={live} at={s.since} heard={c.heard.value} />
      </a>
    </li>
  )
}

/**
 * A pane whose agent shows no session yet, as one tmag started that asks
 * something first, a trust dialog or its picker of conversations: named as
 * its session will be, and opening its screen.
 */
export function PaneRow({ b, inProject = false }: { b: Bare; inProject?: boolean }) {
  const { c, p } = b
  const w = paneWhere(b)
  const live = c.live.value
  const agent = p.agent ?? ''
  const label = paneLabel(b)
  const to: Route = { name: 'pane', at: c.name, pane: `${p.server}:${p.id}` }
  const r = route.value
  const open = r.name === 'pane' && r.at === c.name && (r.pane === to.pane || r.pane === p.id)
  const several = computers.value.length > 1
  return (
    <li class="row" data-glyph="starting">
      <a
        class={cls('row-link', open && 'is-sel', !live && 'is-off')}
        href={hash(to)}
        aria-current={open ? 'page' : undefined}
      >
        <span class="row-g">
          <Glyph kind="starting" />
        </span>
        <span class="row-main">
          <span class="row-title">{label || (inProject ? agentName(agent) : (w?.name ?? agentName(agent)))}</span>
          <Meta
            parts={[
              (label || !inProject) && <Tag agent={agent} />,
              spot(w, inProject || !label),
              'no session yet',
              several && !inProject && title(c),
            ]}
          />
        </span>
        <When live={live} heard={c.heard.value} />
      </a>
    </li>
  )
}

// leftBy is how many files tracked in the work tree of a place agents left
// changed and were not committed, as work an agent left half done, and
// whether there are more than tmag listed: files it never added are left
// out, as what a check or a probe left beside the work. Only a read for the
// time an agent last ran there says anything.
export function leftBy({ c, place }: Left): { n: number; more: boolean } | undefined {
  if (!place.repo) return undefined
  const read = c.leftOf(treeOf(place)).value.value
  const changes = read?.at === place.at ? read.changes : undefined
  if (!changes) return undefined
  return { n: changes.files.filter((f) => f.status !== '??').length, more: !!changes.truncated }
}

// useLeft reads what the work tree of a place agents left changed, as it
// shows, and again as the places are read anew, which the computer reads
// only once tmag names a later time an agent ran there, or after a read
// that failed; and says what leftBy says of it.
export function useLeft(l: Left | undefined): { n: number; more: boolean } | undefined {
  const c = l?.c
  const place = l?.place
  const tree = place ? treeOf(place) : ''
  const repo = !!place?.repo
  const listed = c?.places.value.began
  // biome-ignore lint/correctness/useExhaustiveDependencies: each read of the places is a chance to read a failed place again
  useEffect(() => {
    if (c && place && repo && c.can('changes')) c.loadLeft(tree, place.at)
  }, [c, tree, place?.at, repo, listed])
  return l && leftBy(l)
}

/** What a place left uncommitted, in a word, once it is read and only if it left something. */
export const uncommitted = (left: { n: number; more: boolean } | undefined) =>
  left?.n ? `${left.n}${left.more ? '+' : ''} uncommitted` : ''

/** How long ago an agent last ran in a place, in words. */
export const ranAgo = (at: string) => {
  const t = ago(at, now.value)
  return t === 'now' || !t ? t : `${t} ago`
}

/**
 * A place agents ran in lately that none runs in now: its project and
 * branch, how many files it left uncommitted and when an agent last ran
 * there, and, where places name alike, the path that tells it apart. It
 * opens the place; its + starts an agent there.
 */
export function PlaceRow({ l, apart }: { l: Left; apart?: string }) {
  const { c, place, w } = l
  const left = useLeft(l)
  const to: Route = { name: 'place', at: c.name, dir: place.dir }
  const open = opens(route.value, to)
  const several = computers.value.length > 1
  const home = c.places.value.value?.home
  return (
    <li class="row row-place" data-glyph="place">
      <a
        class={cls('row-link', open && 'is-sel', !c.live.value && 'is-off')}
        href={hash(to)}
        aria-current={open ? 'page' : undefined}
        title={tilde(place.dir, home)}
      >
        <span class="row-g">
          <Glyph kind="place" />
        </span>
        <span class="row-main">
          <span class="row-title">
            {w.name}
            {w.branch && <span class="row-br"> · {w.branch}</span>}
          </span>
          <Meta
            parts={[
              apart && <bdi class="row-path">{apart}</bdi>,
              !!left?.n && <span class="dirty">{uncommitted(left)}</span>,
              ranAgo(place.at),
              several && title(c),
            ]}
          />
        </span>
      </a>
      {c.can('start') && (
        <a
          class="btn-icon row-plus"
          href={hash({ name: 'start', at: c.name, dir: place.dir })}
          aria-label={`New agent in ${w.name}`}
          title="Start an agent here"
        >
          <Icon name="plus" />
        </a>
      )}
    </li>
  )
}
