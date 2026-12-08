import './shell/shell.css'
import type { VNode } from 'preact'
import { useRef } from 'preact/hooks'
import type { Route } from '../route'
import { computers, go, named, nextAfter, reviewing, route, waits } from '../store'
import { ComputersSheet, Missing, Nameless, Pair, PairSheet } from './computers/Computers'
import { wide } from './frame'
import { useKeys } from './keys'
import { Spoken } from './kit/say'
import { LaunchSheet } from './launch/Launch'
import { NowPage, PlaceView, StageEmpty } from './now/Now'
import { PaneView } from './screen/Screen'
import { SessionView } from './session/Session'
import { Desktop } from './shell/Desktop'
import { Phone } from './shell/Phone'

// App shows what the address names: beside the list of sessions where the
// window has room for both, one page at a time where it has not. A sheet,
// as the start sheet, the computers' or pairing another, lies over what
// showed before it, which neither the keyboard nor assistive technology
// reaches while it does. Wherever it is, n goes on to what waits next.
export function App() {
  const r = route.value
  const page = useRef<Route>({ name: 'inbox' })
  useKeys({ n: onward })
  if (!computers.value.length)
    return (
      <div id="app">
        <Pair />
        <Spoken />
      </div>
    )
  const sheet = sheetOf(r)
  if (!sheet) page.current = r
  const under = page.current
  const desk = wide.value
  return (
    <div id="app">
      {desk ? (
        <Desktop stage={stageOf(under, true)} covered={!!sheet} />
      ) : (
        <Phone page={stageOf(under, false)} pageKey={keyOf(under)} covered={!!sheet} />
      )}
      {sheet}
      <Spoken />
    </div>
  )
}

// onward goes on to what waits next, reviewing what waits one after
// another: from a session, in its place, rising; from anywhere else, to the
// first.
function onward() {
  const r = route.value
  const c = r.name === 'session' ? named(r.at) : undefined
  const next = c && r.name === 'session' ? nextAfter(c, r.id) : waits.value[0]
  if (!next) return
  reviewing.value = true
  go({ name: 'session', at: next.c.name, id: next.s.id }, { up: !!c })
}

/** Which page a route shows on a phone: its lenses and requests are the same page. */
function keyOf(r: Route): string {
  switch (r.name) {
    case 'session':
      return `s:${r.at}/${r.id}`
    case 'pane':
      return `p:${r.at}/${r.pane}`
    case 'place':
      return `d:${r.at}/${r.dir}`
    default:
      return r.name
  }
}

// sheetOf is the sheet a route opens over what showed, if it opens one.
function sheetOf(r: Route): VNode | null {
  if (r.name === 'settings') return <ComputersSheet />
  if (r.name === 'add') return <PairSheet />
  // The start sheet tells one start link from another itself.
  if (r.name === 'start') return <LaunchSheet key="start" at={r.at} dir={r.dir} resume={r.resume} />
  return null
}

// stageOf is what a route shows: beside the list, on the stage; on a
// phone, as its page.
function stageOf(r: Route, desk: boolean): VNode {
  if (r.name === 'session' || r.name === 'pane' || r.name === 'place') {
    const c = named(r.at)
    if (!c) return <Missing name={r.at} />
    if (c.info.value && !c.info.value.instance) return <Nameless c={c} />
    if (r.name === 'session')
      return <SessionView key={`${r.at}/${r.id}`} c={c} id={r.id} request={r.request} view={r.view} />
    if (r.name === 'pane') return <PaneView key={`${r.at}/${r.pane}`} c={c} pane={r.pane} />
    return <PlaceView key={`${r.at}/${r.dir}`} c={c} dir={r.dir} />
  }
  return desk ? <StageEmpty /> : <NowPage />
}
