import './shell/shell.css'
import type { VNode } from 'preact'
import { useRef } from 'preact/hooks'
import { pageOf, type Route } from '../route'
import { computers, go, named, nextAfter, reviewing, route, waits } from '../store'
import { ComputersSheet, Missing, Nameless, Pair, PairSheet } from './computers/Computers'
import { wide } from './frame'
import { useKeys } from './keys'
import { Leaving, useLeaving } from './kit/leave'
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
// reaches while it does, and goes the way it came once the address no
// longer names it; one that opens as another goes is a sheet of its own,
// in place of that one. Wherever it is, n goes on to what waits next.
export function App() {
  const r = route.value
  const page = useRef<Route>({ name: 'inbox' })
  const slot = useRef<HTMLDivElement>(null)
  const sheet = sheetOf(r)
  const over = useLeaving(sheet, slot)
  const opened = useRef({ open: false, n: 0 })
  if (sheet && !opened.current.open) opened.current.n++
  opened.current.open = !!sheet
  useKeys({ n: onward })
  if (!computers.value.length)
    return (
      <div id="app">
        <Pair />
        <Spoken />
      </div>
    )
  if (!sheet) page.current = r
  const under = page.current
  const desk = wide.value
  return (
    <div id="app">
      {desk ? (
        <Desktop stage={stageOf(under, true)} covered={!!sheet} />
      ) : (
        <Phone page={stageOf(under, false)} pageKey={pageOf(under)} covered={!!sheet} />
      )}
      {over.shown && (
        <div class="sheet-slot" ref={slot} key={opened.current.n}>
          <Leaving.Provider value={over.leaving}>{over.shown}</Leaving.Provider>
        </div>
      )}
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
