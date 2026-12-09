import './screen.css'
import type { ComponentChildren, RefObject } from 'preact'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { agentName } from '../../agents'
import { columns, type Run } from '../../ansi'
import { Failure } from '../../api'
import type { Computer, Read } from '../../computer'
import type { Key, Pane, ScreenDoc, Session } from '../../contract'
import { explain, outcome } from '../../explain'
import { where } from '../../places'
import { hash } from '../../route'
import { computers, labelOf, paneLabel, startText, title, whereIs } from '../../store'
import { find, paneOf } from '../../view'
import { wide } from '../frame'
import { capturing, typing, useHints, useKeys } from '../keys'
import { cls } from '../kit/cls'
import { Fold } from '../kit/Fold'
import { Glyph } from '../kit/Glyph'
import { Icon } from '../kit/Icon'
import { Island } from '../kit/Island'
import { useRereads } from '../kit/pace'
import { say } from '../kit/say'
import { Tag } from '../kit/Tag'
import { Page, Stage, useHeight } from '../shell/Frame'
import { jumpOf, ShowInTmux } from '../tmux'
import { InkLines } from './Ink'
import { chRatio, linesOf } from './ink'
import { DeskKeys, echo, KeyLine, PhoneKeys, type Wait } from './Keys'

// A pane's screen is ink: one dark material in either theme, true to the
// pane's columns and rows, which only its type fits. Beside the list it is
// a device on the stage: its head, the rows, the line over the keys and the
// keys, its type sized so that the pane fits the room the stage gives it,
// between the smallest a desk reads and the largest it needs. On a phone it
// fills the page under its bar, fitted to the phone's width where that
// leaves its type 9 px or more, else at 11 px, which the person pans from
// the bottom left, or sees whole as they tap twice; the keys stay at the
// page's foot, under what a session asks, if it asks something.

// The type a phone shows a pane at: fitted where it would be no smaller
// than legible, else panned at a size read at once, no larger than a
// desk's.
const legible = 9
const panned = 11
const largest = 13

// useEnd keeps the end of what scrolls in view as what it shows is read
// again and its room changes, as a terminal shows its last rows, until the
// person scrolls away from the end; a screen shorter than its room shows at
// its top.
function useEnd(ref: RefObject<HTMLElement | null>, shown: unknown) {
  const end = useRef(true)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => {
      end.current = el.scrollHeight - el.scrollTop - el.clientHeight < 2
    }
    const follow = () => {
      if (end.current) el.scrollTop = el.scrollHeight
    }
    const sizes = new ResizeObserver(follow)
    sizes.observe(el)
    el.addEventListener('scroll', read, { passive: true })
    return () => {
      sizes.disconnect()
      el.removeEventListener('scroll', read)
    }
  }, [ref])
  // biome-ignore lint/correctness/useExhaustiveDependencies: what it shows changes what its end is
  useLayoutEffect(() => {
    const el = ref.current
    if (el && end.current) el.scrollTop = el.scrollHeight
  }, [ref, shown])
}

/** A screen, read, as a pane's ink shows it. */
interface Shown {
  c: Computer
  /** What keys go to: a session, or a pane. */
  target: string
  lines: Run[][]
  cols: number
  rows: number
  /** What it is the screen of, for assistive technology and the device's head. */
  name: string
  /** Where it is, as its computer and its pane. */
  place: string
  /** What a screen that could not be read again says. */
  stale: string
  /** Whether the computer types keys on it. */
  hears: boolean
  wait: Wait
  press: (key: Key) => void
  field: RefObject<HTMLInputElement | null>
}

// Device is a screen on a desk's stage. Where the computer types keys, it
// takes a keyboard's as the keys under it do: a click, i, or the key at
// the end of its keys gives it the keyboard, which lights its edge and dims
// the rest of the page, and Ctrl+] takes it back. A key the computer types
// goes as that key, pressing its cap where the keys have one; a character
// it does not, and what is pasted, goes into the line over the keys, and
// the focus with it, for the person to send it. Text the person selects
// stays theirs to copy, ^C included.
function Device({ s, title: head }: { s: Shown; title: string }) {
  const { c, target, lines, hears, field } = s
  const term = useRef<HTMLDivElement>(null)
  const on = capturing.value
  useEffect(
    () => () => {
      capturing.value = false
    },
    [],
  )
  useKeys({ i: hears && (() => term.current?.focus({ preventScroll: true })) })
  useEnd(term, lines)
  const line = c.lineOf(target)
  const toLine = (text: string) => {
    line.text.value += text
    field.current?.focus()
  }
  return (
    <div
      class={cls('ink-device', on && 'is-capturing', s.wait === 'busy' && 'busy')}
      style={{ '--cols': String(s.cols), '--rows': String(s.rows) }}
    >
      <div class="ink-head">
        <Icon name="terminal" size="sm" />
        <span class="ink-title">{head}</span>
        <span class="sp" />
        {s.stale && (
          <span class="ink-note stale" role="status" title={s.stale}>
            {s.stale}
          </span>
        )}
        {on && <span class="ink-keys">KEYS</span>}
        <span class="ink-geo">
          {s.place} · {s.cols}×{s.rows}
        </span>
      </div>
      <div
        ref={term}
        class={cls('ink-screen', hears && 'terminal')}
        role="document"
        aria-roledescription="terminal"
        aria-label={`Screen of ${s.name}`}
        {...(hears && {
          tabIndex: 0,
          onFocus: () => (capturing.value = true),
          onBlur: () => (capturing.value = false),
          onKeyDown: (k) => {
            const does = typing(k, (key) => c.canKey(key), line.text.value, !!getSelection()?.toString())
            if (!does) return
            k.preventDefault()
            if ('leave' in does) k.currentTarget.blur()
            else if ('text' in does) toLine(does.text)
            else {
              echo(k.currentTarget.parentElement, does.key)
              c.press(target, does.key).catch((e) => say(outcome(e, 'keys'), true))
            }
          },
          onPaste: (p) => {
            const text = p.clipboardData?.getData('text') ?? ''
            if (!text) return
            p.preventDefault()
            toLine(text)
          },
        })}
      >
        <InkLines lines={lines} />
      </div>
      {hears && (
        <>
          <KeyLine c={c} target={target} place={s.place} press={s.press} wait={s.wait} field={field} />
          <DeskKeys
            press={s.press}
            wait={s.wait}
            capture={{
              on,
              toggle: () => (on ? term.current?.blur() : term.current?.focus({ preventScroll: true })),
            }}
          />
        </>
      )}
    </div>
  )
}

// PhoneInk is a screen filling a phone's page, its keys at the page's foot
// under the line, and what the session asks, if anything, over them: it
// rises out of the tray as the session asks, the screen moving up with the
// tray's edge, and folds back into it once answered. The tray takes no room
// while it holds nothing.
function PhoneInk({ s, strip }: { s: Shown; strip?: ComponentChildren }) {
  const { c, target, lines, cols, hears, field } = s
  const box = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  // The page keeps clear of the keys by their height, as its toast does.
  const page = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    page.current = bar.current?.closest<HTMLElement>('.p-page') ?? null
  })
  useHeight(bar, page, '--inkbar-h')
  const [room, setRoom] = useState(0)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => {
      const pad = getComputedStyle(el)
      setRoom(el.clientWidth - Number.parseFloat(pad.paddingLeft) - Number.parseFloat(pad.paddingRight))
    }
    const sizes = new ResizeObserver(measure)
    sizes.observe(el)
    measure()
    return () => sizes.disconnect()
  }, [])
  const [overview, setOverview] = useState(false)
  const fit = room / (cols * chRatio())
  const mode = overview || fit >= legible ? 'fit' : 'pan'
  const size = mode === 'fit' ? Math.min(largest, fit) : panned
  useEnd(box, lines)
  // A pane panned shows from its left, as it shows whole.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the mode changes where the pane starts
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.scrollLeft = 0
    el.scrollTop = el.scrollHeight
  }, [mode])
  // Two taps close in time and place show a panned pane whole, or read it again.
  const tapped = useRef({ at: Number.NEGATIVE_INFINITY, x: 0, y: 0 })
  const tap = (e: MouseEvent) => {
    const was = tapped.current
    if (e.timeStamp - was.at < 350 && Math.hypot(e.clientX - was.x, e.clientY - was.y) < 24) {
      setOverview((o) => !o)
      tapped.current = { at: Number.NEGATIVE_INFINITY, x: 0, y: 0 }
    } else tapped.current = { at: e.timeStamp, x: e.clientX, y: e.clientY }
  }
  const told =
    s.stale ||
    (mode === 'pan'
      ? `${cols} cols · ${panned}px · double-tap for overview`
      : fit < legible
        ? 'overview · double-tap to read'
        : '')
  return (
    <>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: two taps are a finger's gesture over what scrolls, which a key has no use for */}
      <div ref={box} class="p-ink" data-mode={mode} onClick={tap}>
        <div
          class="ink-screen"
          role="document"
          aria-roledescription="terminal"
          aria-label={`Screen of ${s.name}`}
          style={{ fontSize: `${size}px`, '--cols': String(cols) }}
        >
          <InkLines lines={lines} />
        </div>
      </div>
      {told && (
        <span class={cls('p-ink-mode', s.stale && 'stale')} role={s.stale ? 'status' : undefined}>
          {told}
        </span>
      )}
      <div class={cls('p-inkbar', s.wait === 'busy' && 'busy')} ref={bar}>
        <Fold open={!!strip}>
          <div class="strip">{strip}</div>
        </Fold>
        {hears && (
          <>
            <KeyLine c={c} target={target} place={s.place} press={s.press} wait={s.wait} field={field} />
            <PhoneKeys press={s.press} wait={s.wait} typable={c.live.value} line={() => field.current?.focus()} />
          </>
        )}
      </div>
    </>
  )
}

// Unread is a screen not shown: being read, or why it could not be.
function Unread({ read }: { read: Read<ScreenDoc> }) {
  const e = read.error
  const gone = e instanceof Failure && e.code === 'not_found'
  return (
    <div class="ink-state">
      {gone && <p class="ink-state-t">Its pane is gone</p>}
      <p class="ink-state-s">{e ? explain(e) : 'Reading its screen…'}</p>
    </div>
  )
}

// Screen is what a pane shows, read when shown, as ink: a device beside the
// list, the page on a phone. A screen that could not be read again shows
// as it was, and says so, unless its computer does not answer, which the
// page says for it; one that could not be read at all says why, and one
// whose pane tmag no longer finds, that it is gone. Where the computer
// types keys on it, the keys and the line over them type for the person, as
// tmag keys does, each on the screen the page shows, which tmag checks the
// pane still shows right before it types: until a read that began after
// they were typed shows the screen, the keys are on their way, and keep
// their look; while the screen could not be read again, and while the
// computer's watch does not deliver, they wait, dimmed. / goes to the line.
function Screen({
  c,
  target,
  name,
  pane,
  strip,
}: {
  c: Computer
  target: string
  name: string
  pane?: string
  strip?: ComponentChildren
}) {
  const read = c.screenOf(target).value
  const doc = read.value
  const lines = useMemo(() => (doc ? linesOf(doc.text, doc.ansi) : []), [doc])
  const live = c.live.value
  const hears = c.can('keys') && !!doc?.screen
  const field = useRef<HTMLInputElement>(null)
  useKeys({ '/': hears && live && (() => field.current?.focus()) })
  const e = read.error
  const shown: Shown | null = doc
    ? {
        c,
        target,
        lines,
        cols: doc.width ?? Math.max(1, ...lines.map((l) => l.reduce((n, r) => n + columns(r.text), 0))),
        rows: doc.height ?? Math.max(1, lines.length),
        name,
        place: `${title(c)}${pane ? ` ${pane}` : ''}`,
        stale: e && live ? `Not read again: ${explain(e).replace(/[^.]$/, '$&.')} It shows the screen as it was.` : '',
        hears,
        wait: c.keysWait(target),
        press: (key) => {
          if (c.keysWait(target)) return
          c.press(target, key).catch((err) => say(outcome(err, 'keys'), true))
        },
        field,
      }
    : null
  if (wide.value)
    return (
      <div class="lens-pane">{shown ? <Device s={shown} title={doc?.title || name} /> : <Unread read={read} />}</div>
    )
  return shown ? (
    <PhoneInk s={shown} strip={strip} />
  ) : (
    <div class="p-ink">
      <Unread read={read} />
    </div>
  )
}

/** A session's Screen lens; strip is what the session asks, for the phone's bar over the keys. */
export function ScreenLens({ c, s, strip }: { c: Computer; s: Session; strip?: ComponentChildren }) {
  // Read as it shows, again whenever the watch reports the session, which
  // makes a new object of it, and while it shows, as often as the window's
  // focus says: an agent writes to its screen with nothing to report.
  useEffect(() => {
    void c.loadScreen(s.id)
  }, [c, s])
  useRereads(() => c.loadScreen(s.id), true)
  const e = { c, s }
  return (
    <Screen
      c={c}
      target={s.id}
      name={labelOf(e) || whereIs(e)?.name || agentName(s.agent)}
      pane={paneOf(c.view.value, s)?.id}
      strip={strip}
    />
  )
}

// Meta is a line about what a stage or a page shows, its parts apart.
function Meta({ parts }: { parts: ComponentChildren[] }) {
  const shown = parts.filter((p) => p !== false && p !== '' && p != null)
  return (
    <>
      {shown.map((p, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a line's parts are in its order
        <span key={i}>
          {i > 0 && (
            <span class="dot" aria-hidden="true">
              ·
            </span>
          )}
          {p}
        </span>
      ))}
    </>
  )
}

// PaneView is what a pane shows that no session of tmag's does yet, as an
// agent tmag started shows a trust dialog, a login or its picker of
// conversations, with keys to answer it, as a session's screen has them.
// Once the pane shows a session, it links there, and the prompt the pane
// holds for it, one its start could not give, goes into that session's
// message for the person to send. Once its window closed, nothing is read
// or typed there: it says so, and where the window closed before it showed
// a session, offers another agent in its directory, which takes the prompt
// along. The pane is a target as tmag takes it: server:%N, or %N on tmag
// serve's own server.
export function PaneView({ c, pane }: { c: Computer; pane: string }) {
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
    if (reads && !gone) void c.loadScreen(pane)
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
  const program = p ? p.agent || p.command || '' : ''
  const agent = agentName(program)
  const project = p?.cwd ? where(p.cwd, c.repoAt(p.cwd)).name : ''
  const label = p ? paneLabel({ c, p }) : ''
  const name = label || project || agent || `Pane ${id}`
  const jump = gone ? null : jumpOf(c, p, pane)
  const shows = reads && !gone
  useKeys({ g: jump && !jump.unless && jump.show })
  useHints(
    shows && wide.value
      ? [
          { keys: 'i', label: 'keys' },
          { keys: '/', label: 'line' },
          ...(jump && !jump.unless ? [{ keys: 'g', label: 'tmux' }] : []),
        ]
      : [],
  )
  // What it is known to show: a session, or none yet, as tmag proves it.
  const state = gone ? (p?.session ? 'window closed' : 'no session') : session ? 'started' : 'no session yet'
  const meta = (
    <Meta
      parts={[(label || project) && program && <Tag agent={program} />, state, computers.value.length > 1 && title(c)]}
    />
  )
  const open = session && hash({ name: 'session', at: c.name, id: session })
  const desk = wide.value
  // What becomes of it: its session, where to find the prompt it held.
  const onward = gone ? null : open ? (
    <>
      <span class="pn-t" role="status">
        {agent} started.{moved && ' Your prompt waits in its message box.'}
      </span>
      <a class={cls('btn btn-primary', !desk && 'btn-sm')} href={open}>
        Open its session
      </a>
    </>
  ) : held.value ? (
    <span class="pn-t" role="status">
      Your prompt is kept: it goes into the message box once {agent || 'the agent'} shows its session.
    </span>
  ) : null
  const body = !reads ? (
    <Empty title="">{known ? 'tmag on this computer does not read a pane.' : 'Reading its screen…'}</Empty>
  ) : gone && p?.session ? (
    <Empty
      title="Its window closed"
      action={
        open && (
          <a class="btn btn-primary" href={open}>
            Open its session
          </a>
        )
      }
    >
      {moved && "Your prompt waits in its session's message box."}
    </Empty>
  ) : gone ? (
    <Empty
      title="Not started"
      action={
        p?.cwd &&
        c.can('start') && (
          <a class="btn btn-secondary" href={hash({ name: 'start', at: c.name, dir: p.cwd })} onClick={carry}>
            New agent here
          </a>
        )
      }
    >
      Its window closed before it showed a session{held.value ? ', so it did not get your prompt.' : '.'}
    </Empty>
  ) : null
  if (desk)
    return (
      <Stage
        head={
          <>
            {!gone && !session && (
              <span class="sh-g">
                <Glyph kind="starting" />
              </span>
            )}
            <h2 class="sh-title">{name}</h2>
            <span class="sh-meta">{meta}</span>
            <span class="sp" />
            {jump && <ShowInTmux jump={jump} />}
          </>
        }
        lens={body ? undefined : 'screen'}
        island={
          onward && (
            <Island class="pn" label="Its session">
              {onward}
            </Island>
          )
        }
      >
        {body ? <div class="lens-pane">{body}</div> : <Screen c={c} target={pane} name={name} pane={id} />}
      </Stage>
    )
  return (
    <Page title={name} sub={meta} ink={!body} bottom={body && onward && <Island class="pn">{onward}</Island>}>
      {body ? (
        <div class="p-body">{body}</div>
      ) : (
        <Screen c={c} target={pane} name={name} pane={id} strip={onward && <div class="pn">{onward}</div>} />
      )}
    </Page>
  )
}

// Empty is what a pane's page says where it shows no screen, with what the
// person may do from there.
function Empty({
  title,
  action,
  children,
}: {
  title: string
  action?: ComponentChildren
  children?: ComponentChildren
}) {
  return (
    <div class="stage-empty pane-empty">
      {title && <p class="se-t">{title}</p>}
      {children && <p class="se-s">{children}</p>}
      {action && <div class="se-acts">{action}</div>}
    </div>
  )
}
