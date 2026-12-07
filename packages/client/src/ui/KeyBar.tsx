import './KeyBar.css'
import { batch } from '@preact/signals'
import type { ComponentChildren } from 'preact'
import type { Computer } from '../computer'
import type { Key } from '../contract'
import { outcome } from '../explain'
import { Lamp, native } from './axiom'
import { KeyBackspace, KeyDown, KeyEnter, KeyLeft, KeyRight, KeyShift, KeySpace, KeyUp } from './icons'
import { cls } from './kit/cls'
import type { Say } from './kit/Snackbar'
import { Dots } from './kit/State'

interface Cap {
  key: Key
  /** What assistive technology reads. */
  name: string
  label: ComponentChildren
  kind?: string
}

// The keys a person answers an agent's screen with, in two rows on one
// grid of groups by what they do: leaving and moving, then erasing and
// entering; answering yes or no, choosing an option or ticking one, then
// Shift-Tab, which changes Claude Code's mode, and ^C, which a second press
// makes an agent quit, last.
const rows: Cap[][][] = [
  [
    [
      { key: 'Escape', name: 'Escape', label: 'Esc' },
      { key: 'Tab', name: 'Tab', label: 'Tab' },
    ],
    [
      { key: 'Left', name: 'Left', label: <KeyLeft /> },
      { key: 'Up', name: 'Up', label: <KeyUp /> },
      { key: 'Down', name: 'Down', label: <KeyDown /> },
      { key: 'Right', name: 'Right', label: <KeyRight /> },
    ],
    [
      { key: 'BSpace', name: 'Backspace', label: <KeyBackspace /> },
      { key: 'Enter', name: 'Enter', label: <KeyEnter />, kind: 'enter' },
    ],
  ],
  [
    [
      { key: 'y', name: 'y', label: 'y' },
      { key: 'n', name: 'n', label: 'n' },
    ],
    [
      { key: '1', name: '1', label: '1' },
      { key: '2', name: '2', label: '2' },
      { key: '3', name: '3', label: '3' },
      { key: 'Space', name: 'Space', label: <KeySpace /> },
    ],
    [
      {
        key: 'BTab',
        name: 'Shift-Tab',
        label: (
          <>
            <KeyShift />
            <span class="cap-word">Tab</span>
          </>
        ),
      },
      { key: 'C-c', name: 'Control-C', label: '^C' },
    ],
  ],
]

// KeyBar types for the person into what a pane shows, as tmag keys does: the
// line in its field, if any, then the key pressed. Each goes with the screen
// the page shows, which tmag checks the pane still shows right before it
// types; until a read that began after it typed shows the screen, the keys
// are on their way: they keep their look, and the dots of work run along
// the seam over them. While the screen could not be read again, and while
// the computer's watch does not deliver, when what the page shows of the
// session may be out of date, as the page's strip says, the keys wait,
// dimmed. The line, and the keys it sent last, are the computer's, by
// target: they hold what the person typed, or the quit command End put
// there, and the keys on their way, whatever the page shows meanwhile.
export function KeyBar({ c, target, say }: { c: Computer; target: string; say: Say }) {
  const read = c.screenOf(target).value
  const screen = read.value?.screen
  const line = c.lineOf(target)
  const live = c.live.value
  const stale = !live || !!read.error
  const busy = !stale && (line.sending.value || (read.began ?? 0) <= line.typed.value)
  const waiting = stale || busy

  async function press(key: Key) {
    if (!screen || waiting) return
    line.sending.value = true
    const text = line.text.value
    try {
      await c.act({ verb: 'keys', target, screen, keys: [key], ...(text ? { text } : {}) })
      // What the person wrote meanwhile stays for the next key.
      if (line.text.value.startsWith(text)) line.text.value = line.text.value.slice(text.length)
    } catch (e) {
      say(outcome(e, 'keys'), true)
    }
    batch(() => {
      line.typed.value = c.begun
      line.sending.value = false
    })
    c.loadScreen(target)
  }

  if (!screen) return null
  return (
    <div class="keybar">
      {busy && <Dots class="seam" />}
      <form
        class="keyline"
        onSubmit={(e) => {
          e.preventDefault()
          void press('Enter')
        }}
      >
        <input
          class="field line"
          aria-label="Type"
          placeholder="Type, then press a key"
          autocapitalize="none"
          autocomplete="off"
          spellcheck={false}
          enterkeyhint="enter"
          disabled={!live}
          value={line.text.value}
          onInput={(e) => (line.text.value = e.currentTarget.value)}
        />
      </form>
      <div class="keys" aria-busy={busy}>
        {rows.map((groups, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the bar's rows are fixed
          <div key={i} class="key-row">
            {groups.map((group, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a row's groups are fixed
              <div key={j} class="key-group">
                {group.map((k) => (
                  <ax-pressure key={k.key} class="key-press" onDragStartCapture={native}>
                    <Lamp />
                    <button
                      type="button"
                      class={cls('key', k.kind)}
                      aria-label={k.name}
                      title={k.name}
                      disabled={waiting}
                      onClick={() => press(k.key)}
                    >
                      {k.label}
                    </button>
                  </ax-pressure>
                ))}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
