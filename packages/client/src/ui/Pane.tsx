import { cls } from './kit/cls'
import './Pane.css'
import { useEffect, useRef, useState } from 'preact/hooks'
import { Failure } from '../api'
import type { Computer } from '../computer'
import type { Pane } from '../contract'
import { where } from '../places'
import { hash } from '../route'
import { computers, paneLabel, startText, title } from '../store'
import { agentName, find } from '../view'
import { KeyBar } from './KeyBar'
import { useKeys } from './keys'
import { Button } from './kit/Button'
import { Notice } from './kit/Notice'
import { useRereads } from './kit/pace'
import { Header, Screen } from './kit/Screen'
import { say } from './kit/Snackbar'
import { State } from './kit/State'
import { join } from './Row'
import { ScreenView } from './ScreenView'
import { Scroller } from './Scroller'
import { jumpOf, ShowInTmux } from './tmux'
import { wide } from './wide'

// PaneScreen is what a pane shows that no session of tmag's does yet, as an
// agent tmag started shows a trust dialog, a login or its picker of
// conversations, with keys to answer it, as a session's screen has them.
// Once the pane shows a session, it links there, and the prompt the pane
// holds for it, one its start could not give, goes into that session's
// message for the person to send. Once its window closed, nothing is read
// or typed there: it says so, and where the window closed before it showed
// a session, offers another agent in its directory, which takes the prompt
// along. The pane is a target as tmag takes it: server:%N, or %N on tmag
// serve's own server.
export function PaneScreen({ c, pane }: { c: Computer; pane: string }) {
  const at = pane.lastIndexOf(':')
  const server = at < 0 ? '' : pane.slice(0, at)
  const id = pane.slice(at + 1)
  const here = (p: Pane) => p.id === id && (!server || p.server === server)
  const panes = c.view.value.panes
  // What the watch says of the pane, or last said, once its window closed.
  const last = useRef<Pane | undefined>(undefined)
  const found = panes.find((p) => here(p) && p.session) ?? panes.find(here)
  if (found) last.current = found
  const p = found ?? last.current
  // The session it showed, while tmag still knows it.
  const session = p?.session && find(c.view.value, p.session) ? p.session : undefined
  // What it serves is known once it said which computer it is.
  const known = !!c.info.value
  const reads = known && c.can('read')
  const held = c.draftOf(pane)
  const [moved, setMoved] = useState(false)
  const read = c.screenOf(pane).value
  const gone = read.error instanceof Failure && read.error.code === 'not_found'
  // A pane changes with nothing to report: it is read again while its
  // window is open, as often as the page's window's focus says.
  useEffect(() => {
    if (reads && !gone) c.loadScreen(pane)
  }, [c, pane, reads, gone])
  useRereads(() => c.loadScreen(pane), reads && !gone)
  useEffect(() => {
    if (!session || !held.value) return
    const into = c.draftOf(session)
    into.value = into.value ? `${into.value}\n\n${held.value}` : held.value
    held.value = ''
    setMoved(true)
  }, [c, session, held])
  // The prompt it held goes along to another agent started in its
  // directory: into the start sheet's prompt, unless that holds it already.
  const carry = () => {
    const text = held.value
    if (!text) return
    if (!startText.value.includes(text)) startText.value = startText.value ? `${startText.value}\n\n${text}` : text
    held.value = ''
  }
  // It is named as its session will be: by the name its window was given,
  // else by the project its pane is in, the agent first on the line under it.
  const agent = p ? agentName(p.agent || p.command || '') : ''
  const w = p?.cwd ? where(p.cwd, c.repoAt(p.cwd)) : undefined
  const project = w?.name ?? ''
  const label = p ? paneLabel({ c, p }) : ''
  const jump = gone ? null : jumpOf(c, p, pane)
  useKeys({ g: jump && !jump.unless && jump.show })
  // What it is known to show: a session, or none yet, as tmag proves it.
  const state = gone ? (p?.session ? 'window closed' : 'no session') : session ? 'started' : 'no session yet'
  const open = session && hash({ name: 'session', at: c.name, id: session })
  const onward = gone ? null : open ? (
    <div class="started">
      <Notice role="status">
        {agent} started.{moved && ' Your prompt waits in its message box.'}
      </Notice>
      <div class="actions">
        <Button kind="filled" href={open}>
          Open its session
        </Button>
      </div>
    </div>
  ) : held.value ? (
    <Notice role="status">
      Your prompt is kept: it goes into the message box once {agent || 'the agent'} shows its session.
    </Notice>
  ) : null
  const keys = reads && !gone && c.can('keys')
  return (
    <Screen
      class={cls('pane-screen', reads && !gone && 'window')}
      header={
        <Header
          up={!wide.value}
          title={label || project || agent || `Pane ${id}`}
          meta={join([(label || project) && agent, state, computers.value.length > 1 && title(c)])}
          actions={jump && <ShowInTmux jump={jump} />}
        />
      }
      dock={
        onward || keys ? (
          <>
            {onward}
            {keys && <KeyBar c={c} target={pane} say={say} />}
          </>
        ) : undefined
      }
    >
      <Scroller>
        {!reads ? (
          <State kind={known ? 'empty' : 'loading'}>
            {known ? 'tmag on this computer does not read a pane.' : 'Reading its screen…'}
          </State>
        ) : gone && p?.session ? (
          <State title="Its window closed" action={open && <Button href={open}>Open its session</Button>}>
            {moved && "Your prompt waits in its session's message box."}
          </State>
        ) : gone ? (
          <State
            kind="error"
            title="Not started"
            action={
              p?.cwd &&
              c.can('start') && (
                <Button href={hash({ name: 'start', at: c.name, dir: p.cwd })} onClick={carry}>
                  New agent here
                </Button>
              )
            }
          >
            Its window closed before it showed a session{held.value ? ', so it did not get your prompt.' : '.'}
          </State>
        ) : (
          <ScreenView c={c} target={pane} say={say} />
        )}
      </Scroller>
    </Screen>
  )
}
