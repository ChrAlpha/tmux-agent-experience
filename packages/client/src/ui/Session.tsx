import './Session.css'
import { useEffect, useState } from 'preact/hooks'
import { quitOf } from '../agents'
import type { Computer } from '../computer'
import type { Session as S } from '../contract'
import { hash, type View } from '../route'
import { called, computers, go, labelOf, nextAfter, now, title, waits, whereIs } from '../store'
import { agentName, ago, asOf, find, helpers, paneOf, shared, ties } from '../view'
import { Navigation } from './axiom'
import { Changes } from './Changes'
import { Composer } from './Composer'
import { Next } from './icons'
import { KeyBar } from './KeyBar'
import { useKeys } from './keys'
import { cls } from './kit/cls'
import { Menu, type MenuItem } from './kit/Menu'
import { useRereads } from './kit/pace'
import { Header, Screen } from './kit/Screen'
import { say } from './kit/Snackbar'
import { State } from './kit/State'
import { Place, place } from './kit/Tag'
import { Requests } from './Requests'
import { join, word } from './Row'
import { ScreenView } from './ScreenView'
import { Scroller } from './Scroller'
import { Turns } from './Turns'
import { jumpOf, ShowInTmux } from './tmux'
import { wide } from './wide'

type Mode = 'turns' | View
const named: Record<Mode, string> = { turns: 'Turns', screen: 'Screen', changes: 'Changes' }

// Session is one session of a computer: where it runs and what it does, its
// turns, the screen of the pane that shows it and what its directory
// changed, where its computer serves each, what it asks, and the box to
// prompt it. From there the person goes on to the next session that waits
// on them, shows it in tmux, starts another agent where it runs, or ends
// this one. Which of turns, screen and changes shows is in the address,
// and 1, 2 and 3 show each where it does; g shows it in tmux.
export function Session({ c, id, request, view }: { c: Computer; id: string; request?: string; view?: View }) {
  const v = c.view.value
  const ambiguous = shared(v, id)
  const s = ambiguous ? undefined : find(v, id)
  const pane = s && c.can('read') ? paneOf(v, s) : undefined
  const modes: Mode[] = [
    'turns',
    ...(pane ? ['screen' as const] : []),
    ...(s && c.can('changes') ? ['changes' as const] : []),
  ]
  // A request a link names shows with the turns, where its card is open.
  const asked: Mode = request ? 'turns' : (view ?? 'turns')
  const mode = modes.includes(asked) ? asked : 'turns'
  const showScreen = mode === 'screen'
  const gone = c.loaded.value && !s
  // While the person reads up the turns, what the session asks folds to its
  // line, and unfolds as they come back to the end.
  const [reading, setReading] = useState(false)
  const pick = (m: Mode) =>
    go({ name: 'session', at: c.name, id, ...(m === 'turns' ? {} : { view: m }) }, { replace: true })
  const tabs = modes.length > 1 && !gone && !ambiguous
  const shows = (m: Mode) => tabs && modes.includes(m) && (() => pick(m))
  const jump = s ? jumpOf(c, paneOf(v, s), s.id) : null
  useKeys({ 1: shows('turns'), 2: shows('screen'), 3: shows('changes'), g: jump && !jump.unless && jump.show })

  // What the session shows is read again whenever the watch reports it: the
  // view makes a new object of each session an event or a snapshot reports.
  useEffect(() => {
    if (!s) return
    if (mode === 'screen') c.loadScreen(id)
    else if (mode === 'changes') c.loadChanges(id)
    else if (c.can('read')) c.loadTurns(id)
  }, [c, id, s, mode])
  // A screen also changes with nothing to report, as an agent writes: it is
  // read again while it shows, and while the turns show a turn that runs,
  // under which its last rows show, as often as the window's focus says.
  const watching = showScreen || (mode === 'turns' && s?.state === 'working' && !!pane)
  useEffect(() => {
    if (watching && !showScreen) c.loadScreen(id)
  }, [c, id, watching, showScreen])
  useRereads(() => c.loadScreen(id), watching)
  // The person sees the turn it ended, and one that ends while they look,
  // while the page shows: a turn that ends while it is hidden is seen once
  // it shows again.
  const seen = c.seen.value
  useEffect(() => {
    if (!s || !seen) return
    const look = () => document.hidden || c.looked(id)
    look()
    document.addEventListener('visibilitychange', look)
    return () => document.removeEventListener('visibilitychange', look)
  }, [c, id, s, seen])

  const w = s && whereIs({ c, s })
  const live = c.live.value
  return (
    <Screen
      class={cls('session', mode === 'screen' && 'window', mode === 'changes' && 'changes-view')}
      header={
        <Header
          up={!wide.value}
          title={(s && labelOf({ c, s })) || w?.name || (s ? s.id.slice(0, 8) : 'Session')}
          // What it does first, a session that only rests too, so that the
          // line never starts with a bare time; then where in its project it
          // runs, since when, which agent, and where.
          meta={
            s
              ? join([
                  word(s) || 'idle',
                  place(w) && <Place w={w} />,
                  live ? ago(s.since, now.value) : asOf(c.heard.value),
                  agentName(s.agent),
                  helpers(s),
                  computers.value.length > 1 && title(c),
                ])
              : gone
                ? 'not running'
                : ''
          }
          actions={
            <>
              <Onward c={c} id={id} />
              {jump && <ShowInTmux jump={jump} />}
              {s && <SessionMenu c={c} s={s} screen={() => pick('screen')} />}
            </>
          }
          below={
            tabs && (
              <nav class="tabs" aria-label="Show">
                <Navigation at={modes.indexOf(mode)}>
                  {modes.map((m) => (
                    <ax-navigation-item key={m} default={m === mode}>
                      <button class="tab" type="button" aria-pressed={m === mode} onClick={() => pick(m)}>
                        {named[m]}
                      </button>
                    </ax-navigation-item>
                  ))}
                </Navigation>
              </nav>
            )
          }
        >
          {s && <Ties c={c} s={s} />}
        </Header>
      }
      dock={
        !gone && !ambiguous ? (
          <>
            {s && (
              <Requests c={c} s={s} focus={request} folded={mode !== 'turns' || reading} open={() => pick('screen')} />
            )}
            {showScreen && c.can('keys') && c.screenOf(id).value.value?.screen ? (
              <KeyBar c={c} target={id} say={say} />
            ) : (
              <Composer c={c} id={id} s={s} screen={showScreen} say={say} />
            )}
          </>
        ) : undefined
      }
    >
      <Scroller key={mode} onReading={setReading}>
        {ambiguous ? (
          <State kind="error">
            <p class="empty">More than one agent runs a session by this id, and tmag names none of them by it.</p>
          </State>
        ) : gone ? (
          <State title="This session is not running">
            <p class="empty">It ended, or tmag no longer knows it.</p>
          </State>
        ) : mode === 'screen' ? (
          <ScreenView c={c} target={id} />
        ) : mode === 'changes' ? (
          <Changes c={c} id={id} s={s} put={() => pick('turns')} />
        ) : !c.can('read') ? (
          <State>
            <p class="empty">tmag on this computer does not read a session's turns.</p>
          </State>
        ) : (
          <Turns c={c} id={id} s={s} say={say} watch={() => pick('screen')} />
        )}
      </Scroller>
    </Screen>
  )
}

// SessionMenu holds what the person does to a session less often than
// prompting it: start another agent where it runs, or end it. Ending opens
// its screen with the agent's own quit command in the line over its keys,
// which the person sends with Enter once they see what the agent's prompt
// holds, as they would at the computer: the page types nothing for them.
// The command quits only at an idle prompt, so End waits while the session
// works or asks something, and while its computer does not answer, when
// what the page shows of it may be out of date.
function SessionMenu({ c, s, screen }: { c: Computer; s: S; screen: () => void }) {
  const items: MenuItem[] = []
  const pane = paneOf(c.view.value, s)
  if (s.cwd && c.can('start'))
    items.push({ label: 'New agent here', href: hash({ name: 'start', at: c.name, dir: s.cwd }) })
  const quit = quitOf(s.agent)
  if (quit && pane && c.can('keys') && c.can('read')) {
    const line = c.lineOf(s.id).text
    const unless = !c.live.value
      ? 'The computer does not answer'
      : s.state === 'working'
        ? 'Stop its turn first'
        : s.state === 'blocked'
          ? 'Answer what it asks first'
          : line.value && line.value !== quit
            ? 'Send or clear the line on its screen first'
            : undefined
    const onSelect = () => {
      line.value = quit
      screen()
    }
    items.push({ label: `End ${agentName(s.agent)}`, onSelect, ...(unless ? { unless } : {}) })
  }
  if (!items.length) return null
  return <Menu label="More" items={items} />
}

// Onward goes to the next session that waits on the person, in place of
// this one: back still leaves for where they came from.
function Onward({ c, id }: { c: Computer; id: string }) {
  const next = nextAfter(c, id)
  if (!next) return null
  const more = waits.value.filter((e) => e.c !== c || e.s.id !== id).length
  const asks = waits.value.some((e) => (e.c !== c || e.s.id !== id) && e.s.state === 'blocked')
  return (
    <a
      class="onward"
      href={hash({ name: 'session', at: next.c.name, id: next.s.id })}
      aria-label={`Next that waits on you, of ${more}`}
      title={`Next that waits on you, of ${more}`}
      onClick={(e) => {
        e.preventDefault()
        go({ name: 'session', at: next.c.name, id: next.s.id }, { replace: true })
      }}
    >
      <span class={asks ? 'badge' : 'badge ended'}>{more}</span>
      <Next />
    </a>
  )
}

// Ties are the sessions this one works for, those it waits on, the one
// whose ask its last turn answered and the one that started it, each a
// link to it.
function Ties({ c, s }: { c: Computer; s: S }) {
  const all = ties(c.view.value, s)
  if (!all.length) return null
  return (
    <div class="ties">
      {all.map((t) => (
        <a key={`${t.text}/${t.s.agent}/${t.s.id}`} href={hash({ name: 'session', at: c.name, id: t.s.id })}>
          {t.text} {called(c, t.s, s)}
        </a>
      ))}
    </div>
  )
}
