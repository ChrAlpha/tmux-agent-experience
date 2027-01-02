import type { ComponentChildren } from 'preact'
import { useEffect } from 'preact/hooks'
import { treeOf } from '../../attention'
import type { Turn } from '../../contract'
import { snippet, tilde, type Where } from '../../places'
import { asked, plan, shown } from '../../requests'
import { hash, pageOf, type Route } from '../../route'
import {
  type Bare,
  computers,
  type Entry,
  glyph,
  type Left,
  now,
  paneLabel,
  paneWhere,
  route,
  title,
  whereIs,
} from '../../store'
import { lastWord } from '../../turns'
import { agentName, ago, clock, failure, helpers, type Step, status, step, ties } from '../../view'
import { cls } from '../kit/cls'
import { Glyph, type Kind } from '../kit/Glyph'
import { Icon } from '../kit/Icon'
import { Meta, Path } from '../kit/Meta'
import { Tag } from '../kit/Tag'
import { Called, toldOf, useLast } from '../naming'

// The rows of the list: a session, a pane whose agent shows no session yet,
// and a place agents left. Each is one link, its glyph, a title over a line
// of what else says most of it, and how long ago; a row of a computer that
// stopped answering dims and keeps the time the page last heard from it.

/** Whether the route shows the page a row opens, in any of its views. */
const opens = (r: Route, to: Route) => pageOf(r) === pageOf(to)

/** The page a session's row opens. */
const pageFor = ({ c, s }: Entry): Route => ({ name: 'session', at: c.name, id: s.id })

/** Whether the route shows the session a row opens, in any of its views. */
export const opened = (e: Entry) => opens(route.value, pageFor(e))

// spot says where in its project a session runs: the project and its
// branch, or only the branch where the title names the project already.
export function spot(w: Where | undefined, named: boolean) {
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
// answering, when the page last heard from it, which it shows as of; or, of
// one tmag has heard nothing from for long, for how long, as the guess it is.
function When({ live, at, heard, quiet }: { live: boolean; at?: string; heard: number; quiet?: string }) {
  if (quiet)
    return (
      <span class="row-time num" title="A guess: it may still be working">
        {quiet}
      </span>
    )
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

function firstLine(text: string | undefined) {
  for (const line of text?.split('\n') ?? []) {
    const words = snippet(line, 200)
    if (words) return words
  }
}

// A row decides nothing: it opens the session. The row and the stage can
// preview a request the session already read, without fetching its input.
export function preview(
  { c, s }: Entry,
  g: Kind,
  last: Turn | null | undefined,
): { ask?: string; askParts?: string[]; note?: string; code?: boolean } {
  if (g === 'blocked') {
    const open = s.requests.filter((r) => !c.decided.value.has(r.id))
    const r = open[0]
    const kind = !r ? status(s) : r.kind === 'plan' || r.kind === 'question' ? r.kind : r.tool || 'permission'
    const askParts = open.length > 1 ? [`${open.length} asks`, kind] : [kind]
    const request = { askParts, ask: askParts.join(' · ') }
    if (!r) return request
    const doc = c.requestOf(r.id).value
    const input = doc.error ? undefined : doc.value?.input
    if (!input) return request
    if (r.kind === 'question') return { ...request, note: firstLine(asked(input)?.[0]?.question) }
    if (r.kind === 'plan') return { ...request, note: firstLine(plan(input)) }
    // Commands and paths can contain Markdown punctuation that must survive.
    const code = shown(input)
    if (!code) return request
    return { ...request, note: code.length > 200 ? `${code.slice(0, 199)}…` : code, code: true }
  }
  if (g === 'failed' || g === 'unseen') {
    // The watch can report the next turn before the transcript catches up.
    const reply = last?.id === s.turn ? last?.reply : undefined
    return { note: failure(s) || firstLine(reply) }
  }
  const word = lastWord(s, last)
  return { note: word && snippet(word.text, 200) }
}

const fact = (text: string) => <span class="meta-keep">{text}</span>

// What a row says after where it runs when nothing asks. An unseen failure
// has its cause on a line of its own; once seen it stays beside the state.
// That it works its glyph says.
function doing({ s }: Entry, g: Kind, at: Step | null): ComponentChildren[] {
  if (g === 'failed') return [fact('failed')]
  if (s.state === 'idle' && s.kind === 'error') return [fact('failed'), failure(s)]
  if (g === 'unseen') return [fact('finished')]
  if (s.state !== 'working') return s.state === 'unknown' ? [status(s)] : []
  return [at?.kind === 'call' ? at.text : s.kind && fact(status(s)), helpers(s)]
}

/**
 * A session's row: named by the window's label the person or a start gave
 * it, else by what it says it works on, else by what its last turn was
 * asked, else by where it runs (its agent, in its project's section); how
 * it is tied to another session, on a line of its own that no other words
 * cut; and what waits on the person. One that works says what its agent wrote
 * last on its way in place of where it runs, as soon as it wrote something. A
 * row set under the session that started it says so only to what reads the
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
  const to = pageFor(e)
  const open = opened(e)
  const view = c.view.value
  const told = toldOf(e, last)
  const name = told || (inProject ? agentName(s.agent) : (w?.name ?? s.id.slice(0, 8)))
  // A row set in stands under the session that started it, which says that,
  // and that it works for it.
  const tied = ties(view, s)
  const by = inset ? tied.find((t) => t.text === 'started by') : undefined
  const all = tied.filter((t) => t.s !== by?.s || (t.text !== 'started by' && t.text !== 'working for'))
  const tie = all[0]
  const alike = tie ? all.filter((t) => t.text === tie.text).length - 1 : 0
  const several = computers.value.length > 1
  const g = glyph(e)
  const need = g === 'blocked' || g === 'failed' || g === 'unseen' ? g : undefined
  const { askParts, note, code } = preview(e, g, last)
  const at = s.state === 'working' ? step(view, s, c.pulse.value.value, live, now.value) : null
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
          <span class="row-top">
            <span class="row-title">{name}</span>
            <When live={live} at={s.since} heard={c.heard.value} quiet={at?.kind === 'quiet' ? at.text : undefined} />
          </span>
          {by && (
            <span class="hidden">
              started by <Called c={c} s={by.s} here={s} />
            </span>
          )}
          {!(note && s.state === 'working') && (
            <Meta
              parts={[
                !(inProject && !told) && <Tag agent={s.agent} />,
                spot(w, inProject || !told),
                ...(askParts?.map(fact) ?? doing(e, g, at)),
                several && !inProject && <span class="meta-comp">{title(c)}</span>,
              ]}
            />
          )}
          {tie && (
            <span class="row-tie">
              <Icon name="link" size="xs" />
              <span class="row-tie-w">{tie.text} </span>
              <span class="row-tie-n">
                <Called c={c} s={tie.s} here={s} />
              </span>
              {alike > 0 && <span class="row-tie-w"> +{alike}</span>}
            </span>
          )}
          {note && (
            <span class={cls('row-word', need === 'blocked' ? 'is-code' : `is-${need ?? 'working'}`, code && 'mono')}>
              {note}
            </span>
          )}
        </span>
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
          <span class="row-top">
            <span class="row-title">{label || (inProject ? agentName(agent) : (w?.name ?? agentName(agent)))}</span>
            <When live={live} heard={c.heard.value} />
          </span>
          <Meta
            parts={[
              (label || !inProject) && <Tag agent={agent} />,
              spot(w, inProject || !label),
              'no session yet',
              several && !inProject && <span class="meta-comp">{title(c)}</span>,
            ]}
          />
        </span>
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
    if (c && place && repo) c.loadLeft(tree, place.at)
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
              apart && (
                <Path key="path" class="row-path">
                  {apart}
                </Path>
              ),
              !!left?.n && <span class="dirty">{uncommitted(left)}</span>,
              ranAgo(place.at),
              several && <span class="meta-comp">{title(c)}</span>,
            ]}
          />
        </span>
      </a>
      <a
        class="btn-icon row-plus"
        href={hash({ name: 'start', at: c.name, dir: place.dir })}
        aria-label={`New agent in ${w.name}`}
        title="Start an agent here"
      >
        <Icon name="plus" />
      </a>
    </li>
  )
}
