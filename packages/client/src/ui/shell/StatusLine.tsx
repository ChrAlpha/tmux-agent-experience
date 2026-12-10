import type { Computer } from '../../computer'
import { computers, counts, go, title } from '../../store'
import { asOf } from '../../view'
import { capturing, hints, mod } from '../keys'
import { cls } from '../kit/cls'
import { Glyph, type Kind } from '../kit/Glyph'
import { Pop } from '../kit/Pop'
import { Act, said } from '../kit/say'

// StatusLine is the foot of the page beside a list, in tmux's register: the
// computers, each with whether it answers, which open their sheet; how many
// sessions wait, fail, work and ended unseen, each once; and on its right
// what the page says, else the keys the stage offers, else while a pane's
// screen has the keyboard, that it does and how to take it back.
export function StatusLine() {
  const s = said.value
  return (
    <footer class="statusline">
      {capturing.value ? (
        <>
          <span class="sl-mode">KEYS</span>
          <span class="sl-dim">Ctrl+] to take the keyboard back</span>
        </>
      ) : (
        <button type="button" class="sl-comps" title="Computers" onClick={() => go({ name: 'settings' })}>
          {computers.value.map((c) => (
            <Health key={c.name} c={c} />
          ))}
        </button>
      )}
      <span class="sl-sep" aria-hidden="true">
        │
      </span>
      <Counts />
      <span class="sp" />
      <span class="sl-right">
        {s ? (
          <span class={cls('sl-msg', s.error && 'is-error')} key={s.id}>
            <span aria-hidden="true">{s.text}</span>
            <Act s={s} />
          </span>
        ) : (
          <Hints />
        )}
      </span>
    </footer>
  )
}

// Health is a computer on the status line: whether it answers, and as of
// when the page shows it, where it does not.
function Health({ c }: { c: Computer }) {
  const off = !c.live.value && !!c.problem.value
  return (
    <span class={cls('sl-c', off && 'is-off')}>
      <span class={cls('hdot', off && 'is-off')} aria-hidden="true" />
      {title(c)}
      {c.outdated.value ? (
        <span class="sl-dim"> tmag {c.outdated.value}, too old</span>
      ) : (
        off && <span class="sl-dim"> not answering · {asOf(c.heard.value)}</span>
      )}
    </span>
  )
}

const counted: { kind: Kind; key: 'blocked' | 'failed' | 'working' | 'unseen'; word: string; one?: string }[] = [
  { kind: 'blocked', key: 'blocked', word: 'need you', one: 'needs you' },
  { kind: 'failed', key: 'failed', word: 'failed' },
  { kind: 'working', key: 'working', word: 'working' },
  { kind: 'unseen', key: 'unseen', word: 'done' },
]

// Counts says how many sessions the page draws with each glyph that counts,
// only those there are: a zero would paint a demand that is not there.
function Counts() {
  const n = counts.value
  const shown = counted.filter((c) => n[c.key])
  return (
    <span class="sl-counts">
      {shown.length ? (
        shown.map((c) => (
          <span key={c.key}>
            <Glyph kind={c.kind} label={false} />
            {n[c.key]} {(n[c.key] === 1 && c.one) || c.word}
          </span>
        ))
      ) : (
        <span class="sl-dim">nothing running</span>
      )}
    </span>
  )
}

const keys: { head: string; rows: [string[], string][] }[] = [
  {
    head: 'Move',
    rows: [
      [['j', 'k'], 'Next and previous row'],
      [['n'], 'Next that waits on you'],
      [['1', '2', '3'], 'Turns, Screen, Changes'],
      [['['], 'Show or hide the list'],
      [['/'], 'Message box'],
    ],
  },
  {
    head: 'Decide what an agent asks',
    rows: [
      [[mod, '⏎'], 'Allow, submit, approve'],
      [[mod, '⌫'], 'Deny'],
      [['⇧', mod, '⌫'], 'Deny with a note'],
    ],
  },
  {
    head: 'Your view',
    rows: [
      [['c'], 'Start an agent'],
      [['g'], 'Show in tmux'],
    ],
  },
  {
    head: 'Screen',
    rows: [
      [['i'], 'Give the screen the keyboard'],
      [['Ctrl', ']'], 'Take it back'],
    ],
  },
]

// Hints names the keys the stage offers, and every key in a popover.
function Hints() {
  return (
    <span class="sl-hints">
      {hints.value.map((h) => (
        <span key={h.keys}>
          <kbd>{h.keys}</kbd> {h.label}
        </span>
      ))}
      <Pop
        align="right"
        up
        menu={false}
        label="Keys"
        class="kp"
        anchor={(a) => (
          <button
            type="button"
            class="sl-keys"
            ref={a.ref}
            aria-expanded={a['aria-expanded']}
            aria-haspopup={a['aria-haspopup']}
            popovertarget={a.popovertarget}
          >
            ? keys
          </button>
        )}
      >
        {keys.map((g) => (
          <div key={g.head} class="kp-g">
            <div class="kp-h">{g.head}</div>
            {g.rows.map(([ks, what]) => (
              <div key={what} class="kp-row">
                <span>{what}</span>
                <span class="kp-k">
                  {ks.map((k) => (
                    <kbd key={k}>{k}</kbd>
                  ))}
                </span>
              </div>
            ))}
          </div>
        ))}
      </Pop>
    </span>
  )
}
