import type { RefObject, TargetedAnimationEvent } from 'preact'
import { useLayoutEffect, useState } from 'preact/hooks'
import type { Computer } from '../../computer'
import type { Key } from '../../contract'
import { apple } from '../keys'
import { Kbd } from '../kit/Button'
import { cls } from '../kit/cls'

/** Why keys wait, if they do: on the computer or its screen, or on keys on their way. */
export type Wait = 'stale' | 'busy' | undefined

interface Cap {
  key: Key
  /** What assistive technology reads, and the title over it. */
  name: string
  label: string
  class?: string
}

// The control key as this keyboard's own keys name it.
const ctrl = apple ? '⌃' : '^'

const esc: Cap = { key: 'Escape', name: 'Escape', label: 'esc' }
const tab: Cap = { key: 'Tab', name: 'Tab', label: 'tab' }
const backTab: Cap = { key: 'BTab', name: 'Shift-Tab', label: '⇧tab' }
const arrows: Cap[] = [
  { key: 'Left', name: 'Left', label: '←' },
  { key: 'Up', name: 'Up', label: '↑' },
  { key: 'Down', name: 'Down', label: '↓' },
  { key: 'Right', name: 'Right', label: '→' },
]
const stop: Cap = { key: 'C-c', name: 'Control-C', label: `${ctrl}C` }

// The keys a desk answers an agent's screen with, in one row: leaving and
// moving, then erasing, choosing and entering, and ^C, which a second press
// makes an agent quit, last.
const desk: Cap[] = [
  esc,
  tab,
  backTab,
  ...arrows,
  { key: 'BSpace', name: 'Backspace', label: '⌫' },
  { key: 'Space', name: 'Space', label: 'space', class: 'key-space' },
  { key: 'Enter', name: 'Enter', label: `${apple ? 'return' : 'enter'} ⏎`, class: 'key-w' },
  stop,
]

// The keys a thumb answers it with, two rows of eight: leaving and moving,
// and ^C; then the line, answering yes or no, choosing an option, ticking
// one and entering.
const thumb: (Cap | 'line')[] = [
  esc,
  tab,
  backTab,
  ...arrows,
  stop,
  'line',
  { key: 'y', name: 'y', label: 'y' },
  { key: 'n', name: 'n', label: 'n' },
  { key: '1', name: '1', label: '1' },
  { key: '2', name: '2', label: '2' },
  { key: '3', name: '3', label: '3' },
  { key: 'Space', name: 'Space', label: '␣' },
  { key: 'Enter', name: 'Enter', label: '⏎' },
]

// keep leaves the focus where it is as a key is pressed: on the screen that
// has the keyboard, or in the line, whose keyboard stays up on a phone.
const keep = (e: MouseEvent) => e.preventDefault()

// down plays a cap's press and its way back up whole, however short the
// press was: is-down, from the frame after it, once what the press changed
// is drawn, the capture key's look among it; from its start again where it
// still plays; and gone once it played (up).
function down(cap: Element | null | undefined) {
  if (!cap) return
  requestAnimationFrame(() => {
    cap.classList.remove('is-down')
    void (cap as HTMLElement).offsetWidth
    cap.classList.add('is-down')
  })
}

const up = (e: TargetedAnimationEvent<HTMLButtonElement>) => e.currentTarget.classList.remove('is-down')

/** A key a screen took from a keyboard, which presses its cap in the keys under it, where there is one. */
export const echo = (device: Element | null, key: string) =>
  down(device?.querySelector(`.keybar .key[data-key="${CSS.escape(key)}"]`))

function KeyCap({ k, press, wait }: { k: Cap; press: (key: Key) => void; wait: Wait }) {
  return (
    <button
      type="button"
      class={cls('key', k.class)}
      data-key={k.key}
      aria-label={k.name}
      title={k.name}
      disabled={!!wait}
      onMouseDown={keep}
      onClick={(e) => {
        down(e.currentTarget)
        press(k.key)
      }}
      onAnimationEnd={up}
    >
      {k.label}
    </button>
  )
}

// DeskKeys are the keys under a screen on a desk, and the key that gives
// the screen the keyboard, or takes it back, where it takes one.
export function DeskKeys({
  press,
  wait,
  capture,
}: {
  press: (key: Key) => void
  wait: Wait
  capture?: { on: boolean; toggle: () => void }
}) {
  return (
    <div class="keybar">
      {desk.map((k) => (
        <KeyCap key={k.key} k={k} press={press} wait={wait} />
      ))}
      <span class="sp" />
      {capture && (
        <button
          type="button"
          class={cls('key key-cap', capture.on && 'is-on')}
          title={capture.on ? 'Take the keyboard back (Ctrl+])' : 'Give the screen the keyboard (i)'}
          onMouseDown={keep}
          onClick={(e) => {
            down(e.currentTarget)
            capture.toggle()
          }}
          onAnimationEnd={up}
        >
          <Kbd>{capture.on ? `${ctrl}]` : 'i'}</Kbd>
          <span class="kc-w">{capture.on ? 'Release' : 'Capture'}</span>
        </button>
      )}
    </div>
  )
}

// PhoneKeys are the keys under a screen on a phone, Aa among them, which
// goes to the line over them.
export function PhoneKeys({
  press,
  wait,
  line,
  typable,
}: {
  press: (key: Key) => void
  wait: Wait
  line: () => void
  typable: boolean
}) {
  return (
    <div class="pkeys">
      {thumb.map((k) =>
        k === 'line' ? (
          <button
            key="line"
            type="button"
            class="key"
            aria-label="Type a line"
            title="Type a line"
            disabled={!typable}
            onMouseDown={keep}
            onClick={(e) => {
              down(e.currentTarget)
              line()
            }}
            onAnimationEnd={up}
          >
            Aa
          </button>
        ) : (
          <KeyCap key={k.key} k={k} press={press} wait={wait} />
        ),
      )}
    </div>
  )
}

// The target whose line had the focus as the layout it was drawn in gave
// way to another, as a tablet's keyboard takes the height a desk's needs:
// the line drawn in its place takes it back.
let refocus: string | undefined

// KeyLine is the line over a screen's keys: what the person types before a
// key, which goes with it, as tmag keys types text before keys. It holds
// what the person typed, the agent's quit command End put there, and what
// the screen's keys do not type, whatever the page shows meanwhile, and
// says it is not sent while the person is not typing in it. It waits while
// the computer does not answer, keeping what it holds. Escape leaves it.
export function KeyLine({
  c,
  target,
  place,
  press,
  wait,
  field,
}: {
  c: Computer
  target: string
  place: string
  press: (key: Key) => void
  wait: Wait
  field: RefObject<HTMLInputElement | null>
}) {
  const line = c.lineOf(target)
  const text = line.text.value
  const [typing, setTyping] = useState(false)
  useLayoutEffect(() => {
    const el = field.current
    if (el && refocus === target) el.focus({ preventScroll: true })
    refocus = undefined
    return () => {
      if (el && document.activeElement === el) refocus = target
    }
  }, [field, target])
  return (
    <form
      class="keyline"
      onSubmit={(e) => {
        e.preventDefault()
        down(e.submitter)
        press('Enter')
      }}
    >
      <span class="kl-p" aria-hidden="true">
        ›
      </span>
      <input
        ref={field}
        class="kl-in"
        aria-label="Type"
        placeholder={`Type a line into ${place}`}
        autocapitalize="none"
        autocomplete="off"
        spellcheck={false}
        enterkeyhint="enter"
        disabled={!c.live.value}
        value={text}
        onInput={(e) => (line.text.value = e.currentTarget.value)}
        onFocus={() => setTyping(true)}
        onBlur={() => setTyping(false)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.isComposing) e.currentTarget.blur()
        }}
      />
      {text && !typing && <span class="kl-note">staged, not sent</span>}
      <button
        type="submit"
        class="key key-send"
        aria-label="Type it and press Enter"
        title="Type it and press Enter"
        disabled={!!wait}
        onMouseDown={keep}
        onAnimationEnd={up}
      >
        ⏎
      </button>
    </form>
  )
}
