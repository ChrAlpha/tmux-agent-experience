import './App.css'
import { Failure } from '../api'
import type { Computer } from '../computer'
import { minimum } from '../contract'
import { explain } from '../explain'
import { hash, type Route } from '../route'
import { computers, go, going, holding, later, linked, named, nextAfter, notice, route, title, waits } from '../store'
import { clock } from '../view'
import { Computers } from './Computers'
import { Home } from './Home'
import { Chat } from './icons'
import { useKeys } from './keys'
import { Button } from './kit/Button'
import { useSecond } from './kit/clock'
import { cls } from './kit/cls'
import { Notice } from './kit/Notice'
import { Header, Screen, Scroll, Strips } from './kit/Screen'
import { SnackHost } from './kit/Snackbar'
import { State } from './kit/State'
import { Pair } from './Pair'
import { PaneScreen } from './Pane'
import { Session } from './Session'
import { Start } from './Start'
import { wide } from './wide'

// App shows the screen the address names. On a phone that is one screen;
// with room for two, the person's sessions stay beside what they opened.
// What holds for the whole page lies in the bar of the one screen, or of
// the sessions beside what the person opened. What the person opened is
// the same element in both, so that a window that gains or loses the room
// for two, as a tablet's does when its keyboard comes up, keeps what they
// typed there. Wherever it is, n goes on to the next session that waits on
// the person.
export function App() {
  const r = route.value
  const all = computers.value
  useKeys({ n: onward })
  if (!all.length) {
    return (
      <div class="app" data-going={going.value}>
        <Pair />
      </div>
    )
  }
  const two = wide.value
  const detail = opened(r)
  // The computers' screen says how each computer answers in its own row,
  // so its bar says nothing more of it; beside it, the list's bar speaks
  // for the list.
  const strips = (
    <div class="strips">
      <Notices answers={two || r.name !== 'settings'} />
    </div>
  )
  return (
    <div class={cls('app', two && 'wide')} data-going={going.value}>
      {two && (
        <div key="list" class="pane list">
          <SnackHost.Provider value={!detail}>
            <Strips.Provider value={strips}>
              <Home />
            </Strips.Provider>
          </SnackHost.Provider>
        </div>
      )}
      <div key="detail" class={cls('pane', two && 'detail')}>
        <Strips.Provider value={two ? null : strips}>{detail ?? (two ? <Choose /> : <Home />)}</Strips.Provider>
      </div>
    </div>
  )
}

// onward goes on to the next session that waits on the person: from a
// session, as its way on does, in its place; from anywhere else, to the
// first, as its row in the list goes.
function onward() {
  const r = route.value
  const c = r.name === 'session' ? named(r.at) : undefined
  const next = c && r.name === 'session' ? nextAfter(c, r.id) : waits.value[0]
  if (next) go({ name: 'session', at: next.c.name, id: next.s.id }, { replace: !!c })
}

// opened is the screen a route opens over the person's sessions, if it
// opens one: a session, a pane, the start sheet, the computers, or pairing
// another.
function opened(r: Route) {
  if (r.name === 'add') return <Pair adding />
  if (r.name === 'settings') return <Computers />
  if (r.name === 'start' && (named(r.at) || !(r.at || r.dir)))
    // The sheet tells one start link from another itself.
    return <Start key="start" at={r.at} dir={r.dir} />
  if (r.name === 'start' || r.name === 'session' || r.name === 'pane') {
    const c = named(r.at)
    if (!c || r.name === 'start') return <Missing name={r.at} />
    if (c.info.value && !c.info.value.instance) return <Nameless c={c} />
    if (r.name === 'session')
      return <Session key={`${r.at}/${r.id}`} c={c} id={r.id} request={r.request} view={r.view} />
    return <PaneScreen key={`${r.at}/${r.pane}`} c={c} pane={r.pane} />
  }
  return null
}

// Notices say what holds for the whole page: a computer that does not
// answer or is too old, where the screen does not say how each answers, one
// the page forgot, and what became of a start the person left.
function Notices({ answers }: { answers: boolean }) {
  const all = computers.value
  return (
    <>
      {answers && all.map((c) => <Bar key={c.name} c={c} several={all.length > 1} />)}
      {notice.value && <Forgot />}
      {later.value && <Later />}
    </>
  )
}

// A failure that says only that nothing answered, which passes as the
// network comes back.
const unanswered = (p: Error) =>
  p instanceof Failure && (p.code === 'network' || (p.code === 'http' && (p.status === 0 || p.status >= 500)))

// When the page opened: a computer it has not heard from since has been
// silent that long.
const openedAt = Date.now()

// Bar says that a computer's watch does not deliver, quietly while it tries
// again, plainly once it has not answered for 30 s or the reason is not the
// network; or that tmag on it is too old for the page. With several
// computers it names which. It is the one place that says so, but for the
// computers' own rows: what the page shows of the computer is dimmed, as of
// when it last answered, with nothing to do on it. Whichever screen's bar
// shows it, it counts from then.
function Bar({ c, several }: { c: Computer; several: boolean }) {
  const p = c.problem.value
  const failing = !c.live.value && !!p
  const heard = c.heard.value
  const long = useSecond(failing) - (heard || openedAt) >= 30_000
  const on = several ? `${title(c)}: ` : ''
  if (c.live.value && c.outdated.value) {
    return (
      <Notice tone="danger" role="status" class="strip">
        {on}tmag {c.outdated.value} on the computer is older than this page needs. Update it to {minimum} or later.
      </Notice>
    )
  }
  if (!failing || !p) return null
  if (unanswered(p) && !long) {
    return (
      <Notice role="status" class="strip quiet">
        {several ? title(c) : 'The computer'} does not answer. Trying again…
      </Notice>
    )
  }
  const why = unanswered(p)
    ? `${title(c)} has not answered ${heard ? `since ${clock(heard)}` : 'yet'}.`
    : `${on}${explain(p)}`
  return (
    <Notice tone="danger" role="status" class="strip">
      {why} Trying again…
    </Notice>
  )
}

// Forgot says why the page forgot a computer while it works with others,
// with the way to pair it again where that is what brings it back.
function Forgot() {
  const n = notice.value
  if (!n) return null
  return (
    <Notice
      tone="danger"
      role="alert"
      class="strip"
      actions={
        <>
          {n.pair && (
            <Button compact href={hash({ name: 'add' })}>
              Pair it again
            </Button>
          )}
          <Button compact kind="neutral" onClick={() => (notice.value = null)}>
            Dismiss
          </Button>
        </>
      }
    >
      {n.text}
    </Notice>
  )
}

// Later says what became of a start the person left before it ended.
function Later() {
  const l = later.value
  if (!l) return null
  const on = l.go && 'at' in l.go && l.of ? holding(l.instance, l.of) : undefined
  const href = l.go && 'at' in l.go && on ? hash({ ...l.go, at: on.name }) : undefined
  return (
    <Notice
      role="status"
      class="strip"
      actions={
        <>
          {href && (
            <Button compact href={href} onClick={() => (later.value = null)}>
              {l.label}
            </Button>
          )}
          <Button compact kind="neutral" onClick={() => (later.value = null)}>
            Dismiss
          </Button>
        </>
      }
    >
      {l.text}
    </Notice>
  )
}

// Choose is the room beside the sessions before the person opens one.
function Choose() {
  return (
    <Screen class="choose" header={<div class="bar-top" />}>
      <Scroll>
        <div class="choose-in">
          <Chat />
          <p>Choose a session to read its turns.</p>
        </div>
      </Scroll>
    </Screen>
  )
}

// Nameless is a link to a computer that does not say which computer it is,
// of which the page shows nothing.
function Nameless({ c }: { c: Computer }) {
  return (
    <Screen class="session" header={<Header title={title(c)} up={!wide.value} />}>
      <Scroll>
        <State kind={c.problem.value ? 'error' : 'loading'}>
          <p class="empty">{c.problem.value ? explain(c.problem.value) : 'Asking the computer which it is…'}</p>
        </State>
      </Scroll>
    </Screen>
  )
}

// Missing is a link to a computer the page does not work with.
function Missing({ name }: { name: string }) {
  const which = name ? `a computer named ${name}` : `the computer at ${location.host}`
  return (
    <Screen class="session" header={<Header title={name || location.host} up={!wide.value} />}>
      <Scroll>
        <State
          action={
            <Button
              kind="filled"
              onClick={() => {
                linked.value = { hash: location.hash, name }
                location.hash = hash({ name: 'add' })
              }}
            >
              Add it
            </Button>
          }
        >
          <p class="empty">This page does not work with {which}. Add it to open what it links to.</p>
        </State>
      </Scroll>
    </Screen>
  )
}
