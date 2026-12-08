import { useLayoutEffect, useRef } from 'preact/hooks'
import { Failure } from '../api'
import type { Computer } from '../computer'
import { explain, outcome } from '../explain'
import { typing, useKeys } from './keys'
import { Notice } from './kit/Notice'
import type { Say } from './kit/Snackbar'
import { State } from './kit/State'
import { useFollow } from './Scroller'
import { Terminal } from './Terminal'

// ScreenView is what a pane shows, read when shown, in its terminal's
// colours, as a screen of its own that follows the pane's end. A screen that
// could not be read again shows as it was, and says so beside it, unless its
// computer does not answer, which the page's strip says; one that could not
// be read at all says why, and one whose pane tmag no longer finds shows
// nothing. Where the computer types keys, the screen takes a keyboard's as
// the keys under it do: a click or i gives it the focus, which lights the
// seam over them, and Shift+Escape leaves it. A key the computer types goes
// as that key; a character it does not, and what is pasted, goes into the
// line over the keys, and the focus with it, for the person to send it.
export function ScreenView({ c, target, say }: { c: Computer; target: string; say: Say }) {
  const read = c.screenOf(target).value
  const follow = useFollow()
  // biome-ignore lint/correctness/useExhaustiveDependencies: the screen read changes what shows
  useLayoutEffect(follow, [follow, read])
  const view = useRef<HTMLDivElement>(null)
  const e = read.error
  const gone = e instanceof Failure && e.code === 'not_found'
  const s = gone ? undefined : read.value
  const hears = c.can('keys') && !!s?.screen
  useKeys({ i: hears && (() => view.current?.querySelector<HTMLElement>('.terminal')?.focus()) })
  const line = c.lineOf(target)
  const toLine = (text: string) => {
    line.text.value += text
    view.current?.closest('.screen')?.querySelector<HTMLInputElement>('.keyline .line')?.focus()
  }
  return (
    <div class="screen-view" ref={view}>
      {s ? (
        <>
          {e && c.live.value && (
            <Notice tone="danger" role="status" class="stale">
              Not read again: {explain(e).replace(/[^.]$/, '$&.')} It shows the screen as it was.
            </Notice>
          )}
          <Terminal
            text={s.text}
            ansi={s.ansi}
            width={s.width}
            hears={
              hears
                ? {
                    onKeyDown: (k) => {
                      const does = typing(k, (key) => c.canKey(key), line.text.value, !!getSelection()?.toString())
                      if (!does) return
                      k.preventDefault()
                      if ('leave' in does) k.currentTarget.blur()
                      else if ('text' in does) toLine(does.text)
                      else c.press(target, does.key).catch((err) => say(outcome(err, 'keys'), true))
                    },
                    onPaste: (p) => {
                      const text = p.clipboardData?.getData('text') ?? ''
                      if (!text) return
                      p.preventDefault()
                      toLine(text)
                    },
                  }
                : undefined
            }
          />
        </>
      ) : e ? (
        <State kind="error" title={gone ? 'Its pane is gone' : undefined}>
          <p class="empty">{explain(e)}</p>
        </State>
      ) : (
        <State kind="loading">
          <p class="empty">Reading its screen…</p>
        </State>
      )}
    </div>
  )
}
