import { useRef, useState } from 'preact/hooks'
import { Computer } from '../../computer'
import type { Session } from '../../contract'
import { outcome } from '../../explain'
import { holding, instanceOf } from '../../store'
import { agentName, can, ended, follows, stoppable } from '../../view'
import { wide } from '../frame'
import { useKeys } from '../keys'
import { Button } from '../kit/Button'
import { cls } from '../kit/cls'
import { useGrow } from '../kit/grow'
import { Icon } from '../kit/Icon'
import { Island, useGuard } from '../kit/Island'
import { say } from '../kit/say'
import { onward } from './review'

// With a keyboard of its own, Enter sends and Shift+Enter starts a line; a
// phone's Enter starts a line, and Send sends.
const keyboard = typeof matchMedia === 'function' && matchMedia('(hover: hover) and (pointer: fine)').matches

/** A prompt on its way to a session, by the name the page gave it. */
export interface Flying {
  id: number
  text: string
}

// Composer is where the person prompts a session, at the foot of its stage
// while it asks nothing: what they write, a draft the tab keeps until it
// is sent, and the comments they said on its changes, which go with it.
// Its button sends either, and while the person reviews what waits, with
// nothing written, goes on to the next. While a turn runs, Stop stands
// before it, and alone where it would do nothing. / goes to it from a
// keyboard, and Escape leaves it.
export function Composer({
  c,
  id,
  s,
  turns,
  reviewing,
  flying,
}: {
  c: Computer
  id: string
  s: Session | undefined
  /** Whether the turns show, where what is sent shows at their end. */
  turns: boolean
  /** Whether the person reviews what waits, one session after another. */
  reviewing: boolean
  /** Says what is on its way to the session, while it is. */
  flying: (prompt: Flying | null) => void
}) {
  const draft = c.draftOf(id)
  const text = draft.value
  const comments = c.commentsOf(id)
  const said = comments.value
  const [mine, setMine] = useState(false)
  // A prompt on its way from this stage or another holds the next one.
  const busy = mine || c.isSending(id)
  const box = useRef<HTMLTextAreaElement>(null)
  useGrow(box, text)
  const prompts = !s || can(s, 'send')
  useKeys({ '/': prompts && (() => box.current?.focus()) })
  // A prompt is told from the same text sent before by what the turns held
  // as it went: it waits for the first read of them.
  const read = c.turnsOf(id).value
  const ready = !busy && !!s && prompts && c.live.value && !!(read.value || read.error)
  const sendable = ready && (!!text.trim() || said.length > 0)

  // A prompt leaves the box as it goes, and comes back to it if it did not,
  // before what was written meanwhile, at whichever address the page keeps
  // of the computer it went to; not to another computer that answers there
  // since: what is in a box is never what is on its way. The comments it
  // takes leave once it went.
  async function send() {
    setMine(true)
    const instance = instanceOf(c)
    const typed = text.trim() ? text : ''
    const out = [typed, said.length ? c.review(id) : ''].filter(Boolean).join('\n\n')
    draft.value = ''
    const going = c.nextSend()
    flying({ id: going, text: out })
    try {
      try {
        await c.act({ verb: 'send', target: id, text: out }, going)
      } catch (e) {
        // A computer the page let go of meanwhile, as one that refused this
        // device, keeps it for the same instance, should it be paired again.
        const back = holding(instance, c) ?? (instance && instanceOf(c) === instance ? c : undefined)
        if (back && typed) {
          const into = back.draftOf(id)
          into.value = into.value ? `${typed}\n\n${into.value}` : typed
        } else if (instance && typed) Computer.keepFor(instance, id, typed)
        throw e
      }
      comments.value = comments.value.filter((x) => !said.includes(x))
      // It shows at the end of the turns, if they show and it starts one.
      if (!turns || !follows(out)) say('Sent')
    } catch (e) {
      say(outcome(e, 'send', s), true)
    } finally {
      flying(null)
      setMine(false)
    }
  }

  const [stopping, setStopping] = useState(false)
  const stop = () => {
    setStopping(true)
    c.act({ verb: 'interrupt', target: id })
      .then(
        () => say('Interrupt sent'),
        (e) => say(outcome(e, 'interrupt', s), true),
      )
      .finally(() => setStopping(false))
  }
  const runs = !!s && stoppable(s)
  const goes = !!text.trim() || said.length > 0 || reviewing
  // Stop comes where Send was as what the person wrote leaves the box: for a
  // moment it takes no finger's or pointer's press, which was meant for Send.
  const moved = useGuard(runs ? (goes ? 'both' : 'stop') : 'send')
  const halt = runs && (
    <Button
      class={cls('btn-round cmp-stop', moved && 'is-held')}
      icon="stop"
      aria-label="Stop"
      title="Stop its turn"
      busy={stopping}
      disabled={!c.live.value}
      onClick={stop}
    />
  )

  if (!prompts)
    return (
      <Island class="composer" label="Message">
        <div class="cmp-row">
          <p class="cmp-cannot">tmag has no way to prompt this session.</p>
          {halt && <span class="cmp-trail">{halt}</span>}
        </div>
      </Island>
    )
  const agent = s ? agentName(s.agent) : 'it'
  const placeholder = !turns
    ? 'Review note…'
    : s?.state === 'working' && !ended(s)
      ? wide.value
        ? `Message ${agent}; it reads this at its next step`
        : `Message ${agent}…`
      : `Reply to ${agent}…`
  let trail = (
    <Button kind="primary" class="btn-round" type="submit" aria-label="Send" title="Send" disabled={!sendable}>
      <Icon name="up" />
    </Button>
  )
  if (!text.trim() && said.length)
    trail = (
      <Button kind="primary" type="submit" disabled={!sendable}>
        Send review
        <Icon name="up" size="sm" />
      </Button>
    )
  else if (!text.trim() && reviewing)
    trail = (
      <Button kbd={wide.value ? 'n' : undefined} onClick={() => onward(c, id)}>
        Next
        <Icon name="down" size="sm" />
      </Button>
    )
  return (
    <Island class="composer" label="Message">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (sendable) void send()
        }}
      >
        {said.length > 0 && (
          <div class="chips">
            {said.map((x, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: comments only grow at their end
              <span key={i} class="chip">
                <Icon name="comment" size="xs" />
                <span class="mono">
                  {x.file.split('/').pop()}:{x.line}
                </span>
                <span class="chip-t">{x.text}</span>
                <button
                  type="button"
                  class="chip-x"
                  aria-label={`Remove the comment on ${x.file}:${x.line}`}
                  onClick={() => (comments.value = comments.value.filter((y) => y !== x))}
                >
                  <Icon name="x" size="xs" />
                </button>
              </span>
            ))}
          </div>
        )}
        <div class="cmp-row">
          <textarea
            ref={box}
            rows={1}
            class="field cmp-field"
            aria-label="Message"
            placeholder={placeholder}
            value={text}
            onInput={(e) => {
              draft.value = e.currentTarget.value
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.isComposing) {
                e.currentTarget.blur()
                return
              }
              const sends = e.metaKey || e.ctrlKey || (keyboard && !e.shiftKey && !e.isComposing)
              if (e.key === 'Enter' && sends) {
                e.preventDefault()
                if (sendable) void send()
              }
            }}
          />
          <span class="cmp-trail">
            {halt}
            {(!runs || goes) && trail}
          </span>
        </div>
      </form>
    </Island>
  )
}
