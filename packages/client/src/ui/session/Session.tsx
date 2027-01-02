import './session.css'
import type { ComponentChildren } from 'preact'
import { useContext, useEffect, useState } from 'preact/hooks'
import { quitOf } from '../../agents'
import type { Computer } from '../../computer'
import type { Session } from '../../contract'
import { tilde, type Where } from '../../places'
import { words } from '../../requests'
import type { View } from '../../route'
import { computers, glyph, go, now, reviewing, title, waits, whereIs } from '../../store'
import { agentName, ago, asOf, ended, find, paneOf, run, shared, status, ties } from '../../view'
import { ChangesLens } from '../changes/Changes'
import { wide } from '../frame'
import { mod, useHints, useKeys } from '../keys'
import { IconButton } from '../kit/Button'
import { Glyph } from '../kit/Glyph'
import { Icon } from '../kit/Icon'
import { Leaving } from '../kit/leave'
import { Meta as Parts } from '../kit/Meta'
import { Item, Pop, Sep } from '../kit/Pop'
import { useRereads } from '../kit/pace'
import { Seg } from '../kit/Seg'
import { Tag } from '../kit/Tag'
import { Called, nameOf } from '../naming'
import { ScreenLens } from '../screen/Screen'
import { Page, Stage } from '../shell/Frame'
import { jumpOf, ShowInTmux } from '../tmux'
import { Composer, type Flying } from './Composer'
import { DecisionBar, Strip, useDecisions, usePanel } from './Decision'
import { Turns } from './Turns'

type Lens = 'turns' | View
const lensNames: Record<Lens, string> = { turns: 'Turns', screen: 'Screen', changes: 'Changes' }

// SessionView is one session of a computer: what it is and where it runs,
// in its head; its turns, the screen of the pane that shows it and what its
// directory changed, where its computer serves each, as lenses of it; and
// at its foot the bar that decides what it asks, over a lens other than its
// turns once the person opens it there, or else the box to prompt it. From
// its head the person shows it in tmux, starts another agent where it runs,
// ends this one, or goes to the sessions it is tied to.
// Which lens shows is in the address, and 1, 2 and 3 show each where it
// does; g shows it in tmux. While the person reviews what waits, the head
// says how many more do. It is seen as it shows the turn it last ended.
export function SessionView({ c, id, request, view }: { c: Computer; id: string; request?: string; view?: View }) {
  const v = c.view.value
  const ambiguous = shared(v, id)
  const s = ambiguous ? undefined : find(v, id)
  const pane = s ? paneOf(v, s) : undefined
  const lenses: Lens[] = ['turns', ...(pane ? ['screen' as const] : []), ...(s ? ['changes' as const] : [])]
  // A request a link names shows with the turns, where the bar decides it.
  const asked: Lens = request ? 'turns' : (view ?? 'turns')
  const lens = lenses.includes(asked) ? asked : 'turns'
  const gone = c.loaded.value && !s
  const pick = (l: Lens, r?: string) =>
    go(
      { name: 'session', at: c.name, id, ...(l === 'turns' ? (r ? { request: r } : {}) : { view: l }) },
      { replace: true },
    )
  const tabs = lenses.length > 1 && !gone && !ambiguous
  const shows = (l: Lens) => tabs && lenses.includes(l) && (() => pick(l))
  const jump = s ? jumpOf(c, paneOf(v, s), s.id) : null
  useKeys({ 1: shows('turns'), 2: shows('screen'), 3: shows('changes'), g: jump && !jump.unless && jump.show })
  const d = useDecisions(c, s, request)
  const panel = usePanel(lens, d.target)
  useHints([
    ...(tabs ? [{ keys: '1 2 3', label: 'lenses' }] : []),
    ...(jump && !jump.unless ? [{ keys: 'g', label: 'tmux' }] : []),
    ...(d.target && lens === 'turns' ? [{ keys: `${mod}⏎`, label: words(d.target).yes.toLowerCase() }] : []),
  ])

  // The turns are read again whenever the watch reports the session: the
  // view makes a new object of each session an event or a snapshot reports;
  // and while it works, once what its sessions run says tmag heard from it
  // later, as it does while it writes on its way to its reply.
  const heard = s?.state === 'working' ? run(c.pulse.value.value, s)?.last_hook_at : undefined
  // biome-ignore lint/correctness/useExhaustiveDependencies: a later word from it is a reason to read its turns again
  useEffect(() => {
    if (s) c.loadTurns(id)
  }, [c, id, s, heard])
  // Under a turn that runs, its screen is read again as often as the
  // window's focus says, for what the agent says it works on.
  const watching = lens === 'turns' && s?.state === 'working' && !!pane
  useEffect(() => {
    if (watching) c.loadScreen(id)
  }, [c, id, watching])
  useRereads(() => c.loadScreen(id), watching)
  // The person sees the turn it ended, and one that ends while they look,
  // while the page shows: a turn that ends while it is hidden is seen once
  // it shows again, and one that ends as the page leaves is not seen.
  const seen = c.seen.value
  const leaving = useContext(Leaving)
  useEffect(() => {
    if (!s || !seen || leaving) return
    const look = () => document.hidden || c.looked(id)
    look()
    document.addEventListener('visibilitychange', look)
    return () => document.removeEventListener('visibilitychange', look)
  }, [c, id, s, seen, leaving])

  // What asks to be seen comes into view in the turns, from wherever.
  const [shown, setShown] = useState(0)
  const show = () => (lens === 'turns' ? setShown((n) => n + 1) : pick('turns', d.target?.id))
  const [flying, setFlying] = useState<Flying | null>(null)
  const screen = pane ? () => pick('screen') : undefined
  const desk = wide.value

  const name = s ? nameOf({ c, s }, c.turnsOf(id).value.value?.at(-1), !!pane) : 'Session'
  const more = reviewing.value ? waits.value.filter((e) => e.c !== c || e.s.id !== id).length : 0
  const seg = tabs && (
    <Seg
      label="Show"
      block={!desk}
      options={lenses.map((l) => ({ value: l, label: lensNames[l] }))}
      value={lens}
      onChange={(l) => pick(l)}
    />
  )
  const menu = s && <More c={c} s={s} toScreen={() => pick('screen')} />

  let body: ComponentChildren
  if (ambiguous)
    body = <Empty title="More than one agent runs a session by this id" sub="tmag names none of them by it." />
  else if (gone) body = <Empty title="This session is not running" sub="It ended, or tmag no longer knows it." />
  else if (lens === 'screen' && s)
    body = (
      <ScreenLens
        c={c}
        s={s}
        covered={!desk && panel.expanded}
        strip={
          !desk && d.target ? (
            <Strip c={c} d={d} r={d.target} expanded={panel.expanded} onReview={() => panel.set(true)} />
          ) : undefined
        }
      />
    )
  else if (lens === 'changes' && s)
    body = (
      <div class={desk ? 'lens-pane' : 'p-body'}>
        <ChangesLens c={c} s={s} />
      </div>
    )
  else
    body = (
      <Turns
        c={c}
        id={id}
        s={s}
        d={d}
        request={request}
        shown={shown}
        flying={flying}
        screen={screen}
        toChanges={lenses.includes('changes') ? () => pick('changes') : undefined}
      />
    )

  const island =
    gone || ambiguous ? undefined : s && d.target ? (
      <DecisionBar c={c} s={s} d={d} r={d.target} lens={lens} panel={panel} show={show} screen={screen} />
    ) : lens !== 'screen' ? (
      <Composer c={c} id={id} s={s} turns={lens === 'turns'} reviewing={reviewing.value} flying={setFlying} />
    ) : undefined

  if (desk)
    return (
      <Stage
        class="session"
        lens={lens}
        island={island}
        head={
          <>
            {s && (
              <span class="sh-g">
                <Glyph kind={glyph({ c, s })} />
              </span>
            )}
            <h2 class="sh-title">{name}</h2>
            {s && <Meta c={c} s={s} w={whereIs({ c, s })} lens={lens} />}
            <span class="sp" />
            {more > 0 && <span class="sh-q num">{more} more</span>}
            {seg}
            {jump && <ShowInTmux jump={jump} />}
            {menu}
          </>
        }
      >
        {body}
      </Stage>
    )
  return (
    <Page
      class="session"
      glyph={s && <Glyph kind={glyph({ c, s })} />}
      title={name}
      sub={s && <Meta c={c} s={s} w={whereIs({ c, s })} lens={lens} phone />}
      actions={
        (more > 0 || menu) && (
          <>
            {more > 0 && <span class="p-q num">{more} more</span>}
            {menu}
          </>
        )
      }
      lens={seg || undefined}
      ink={lens === 'screen'}
      // The screen keeps its keys at the foot, with a line that says what it
      // asks: the panel that opens from it comes over both.
      bottom={lens === 'screen' && !panel.expanded ? undefined : island}
    >
      {body}
    </Page>
  )
}

// Meta is what the head says of a session under its name: its agent, where
// in its project it runs, on which computer where the page works with
// several, and what it does, since when, which keeps its room as the rest
// gives way, but over its turns while it works, whose end says it; for a
// computer that stopped answering, as of when the page last heard from it.
function Meta({
  c,
  s,
  w,
  lens,
  phone = false,
}: {
  c: Computer
  s: Session
  w: Where | undefined
  lens: Lens
  phone?: boolean
}) {
  const where = w && (
    <span key="where" class="meta-where">
      {!phone && w.name}
      {!phone && w.branch && <span class="slash">/</span>}
      {w.branch ? <span class="br">{w.branch}</span> : phone && w.name}
    </span>
  )
  const state = c.live.value ? (
    !(lens === 'turns' && s.state === 'working') && (
      <span key="state" class="meta-keep">
        {status(s)} <span class="num">{ago(s.since, now.value)}</span>
      </span>
    )
  ) : (
    <span key="state">
      <span class="hdot is-off" aria-hidden="true" />
      {title(c)} is not answering{c.heard.value ? ` · ${asOf(c.heard.value)}` : ''}
    </span>
  )
  return (
    <Parts
      class={phone ? 'meta' : 'sh-meta meta'}
      parts={[
        <Tag key="tag" agent={s.agent} />,
        where,
        computers.value.length > 1 && (
          <span key="on" class="sh-comp">
            {title(c)}
          </span>
        ),
        state,
      ]}
    />
  )
}

// More holds what the person does to a session less often than prompting
// it: where it runs; the sessions it is tied to, each a way to it; start
// another agent where it runs; or end it. Ending opens its screen with the
// agent's own quit command in the line over its keys, which the person
// sends once they see what the agent's prompt holds, as they would at the
// computer: the page types nothing for them. The command quits only at an
// idle prompt, so End waits while the session works in a turn or asks
// something, not once the turn ended, whatever it runs in the background,
// and while its computer does not answer, when what the page shows of it may
// be out of date.
function More({ c, s, toScreen }: { c: Computer; s: Session; toScreen: () => void }) {
  const v = c.view.value
  const pane = paneOf(v, s)
  const home = c.places.value.value?.home
  const all = ties(v, s)
  const starts = !!s.cwd
  const quit = quitOf(s.agent)
  const ends = !!quit && !!pane
  const line = c.lineOf(s.id).text
  const unless = !c.live.value
    ? 'The computer does not answer'
    : s.state === 'working' && !ended(s)
      ? 'Stop its turn first'
      : s.state === 'blocked'
        ? 'Answer what it asks first'
        : line.value && line.value !== quit
          ? 'Send or clear the line on its screen first'
          : undefined
  return (
    <Pop
      align="right"
      label="More"
      class="sh-more"
      anchor={(a) => (
        <IconButton
          ref={a.ref}
          icon="more"
          label="More"
          aria-expanded={a['aria-expanded']}
          aria-haspopup={a['aria-haspopup']}
          popovertarget={a.popovertarget}
        />
      )}
    >
      {(s.cwd || pane) && (
        <div class="pop-info">
          {s.cwd && (
            <div class="pi">
              <span class="pi-k">Directory</span>
              <span class="pi-v mono">{tilde(s.cwd, home)}</span>
            </div>
          )}
          {pane && (
            <div class="pi">
              <span class="pi-k">Pane</span>
              <span class="pi-v mono">{pane.target ?? pane.id}</span>
            </div>
          )}
        </div>
      )}
      {all.length > 0 && <Sep />}
      {all.map((t) => (
        <Item key={`${t.text}/${t.s.agent}/${t.s.id}`} onSelect={() => go({ name: 'session', at: c.name, id: t.s.id })}>
          <Icon name="link" />
          <span class="sh-tie">
            {t.text} <Called c={c} s={t.s} here={s} />
          </span>
        </Item>
      ))}
      {(starts || ends) && <Sep />}
      {starts && s.cwd && (
        <Item onSelect={() => go({ name: 'start', at: c.name, dir: s.cwd ?? '' })}>
          <Icon name="plus" />
          New agent here
        </Item>
      )}
      {ends && quit && (
        <Item
          danger
          disabled={!!unless}
          onSelect={() => {
            line.value = quit
            toScreen()
          }}
        >
          <Icon name="x" />
          End {agentName(s.agent)}
          {unless && <span class="pop-dim">{unless}</span>}
        </Item>
      )}
    </Pop>
  )
}

// Empty is what a session's stage says where it shows no session.
function Empty({ title: t, sub }: { title: string; sub: string }) {
  return (
    <div class={wide.value ? 'lens-pane' : 'p-body'}>
      <div class="empty">
        <p class="empty-t">{t}</p>
        <p class="empty-s">{sub}</p>
      </div>
    </div>
  )
}
