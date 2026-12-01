import { useLayoutEffect } from 'preact/hooks'
import { Failure } from '../api'
import type { Computer } from '../computer'
import { explain } from '../explain'
import { Notice } from './kit/Notice'
import { State } from './kit/State'
import { useFollow } from './Scroller'
import { Terminal } from './Terminal'

// ScreenView is what a pane shows, read when shown, in its terminal's
// colours, as a screen of its own that follows the pane's end. A screen that
// could not be read again shows as it was, and says so beside it, unless its
// computer does not answer, which the page's strip says; one that could not
// be read at all says why, and one whose pane tmag no longer finds shows
// nothing.
export function ScreenView({ c, target }: { c: Computer; target: string }) {
  const read = c.screenOf(target).value
  const follow = useFollow()
  // biome-ignore lint/correctness/useExhaustiveDependencies: the screen read changes what shows
  useLayoutEffect(follow, [follow, read])
  const e = read.error
  const gone = e instanceof Failure && e.code === 'not_found'
  const s = gone ? undefined : read.value
  return (
    <div class="screen-view">
      {s ? (
        <>
          {e && c.live.value && (
            <Notice tone="danger" role="status" class="stale">
              Not read again: {explain(e).replace(/[^.]$/, '$&.')} It shows the screen as it was.
            </Notice>
          )}
          <Terminal text={s.text} ansi={s.ansi} width={s.width} />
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
