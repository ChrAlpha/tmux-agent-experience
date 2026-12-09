import type { ComponentChildren } from 'preact'
import { Failure } from '../../api'
import type { Computer } from '../../computer'
import { minimum } from '../../contract'
import { explain } from '../../explain'
import { hash } from '../../route'
import { computers, type Forgotten, holding, later, notice, title } from '../../store'
import { clock } from '../../view'
import { Button } from '../kit/Button'
import { useSecond } from '../kit/clock'
import { cls } from '../kit/cls'
import { Fold } from '../kit/Fold'
import { Icon } from '../kit/Icon'

// Notices say what holds for the whole page beside what it shows: a
// computer that does not answer or is too old, one the page forgot, and
// what became of a start the person left. Beside a list they stand under
// its head; on a phone, in the head of every page. Each unfolds as it
// comes and folds away as it goes, saying what it said. Before the page
// works with any computer, pairing says what it has to.
export function Notices() {
  const all = computers.value
  if (!all.length) return null
  const n = notice.value
  const l = later.value
  return (
    <>
      {all.map((c) => (
        <Health key={c.name} c={c} several={all.length > 1} />
      ))}
      <Fold open={!!n}>{n && <Forgot n={n} />}</Fold>
      <Fold open={!!l}>{l && <Later l={l} />}</Fold>
    </>
  )
}

// Note is one notice: a mark, what it says, and what may be done about it.
// Quiet while it says only that something is tried again; in a failure's
// red where something failed.
function Note({
  tone,
  role,
  children,
  acts,
}: {
  tone?: 'quiet' | 'failed'
  role: 'status' | 'alert'
  children: ComponentChildren
  acts?: ComponentChildren
}) {
  return (
    <div class={cls('notice', tone && `is-${tone}`)} role={role}>
      {tone === 'quiet' ? (
        <span class="hdot is-off notice-mark" aria-hidden="true" />
      ) : (
        <Icon name="info" class="notice-mark" />
      )}
      <p class="notice-t">{children}</p>
      {acts && <div class="notice-acts">{acts}</div>}
    </div>
  )
}

// A failure that says only that nothing answered, which passes as the
// network comes back.
const unanswered = (p: Error) =>
  p instanceof Failure && (p.code === 'network' || (p.code === 'http' && (p.status === 0 || p.status >= 500)))

// When the page opened: a computer it has not heard from since has been
// silent that long.
const openedAt = Date.now()

// Health says that a computer's watch does not deliver, quietly while it
// tries again, plainly once it has not answered for 30 s or the reason is
// not the network; or that tmag on it is too old for the page. With
// several computers it names which. What the page shows of the computer
// meanwhile is dimmed, as of when it last answered, with nothing to do on
// it. Wherever it shows, it counts from then.
function Health({ c, several }: { c: Computer; several: boolean }) {
  const p = c.problem.value
  const failing = !c.live.value && !!p
  const heard = c.heard.value
  const long = useSecond(failing) - (heard || openedAt) >= 30_000
  const on = several ? `${title(c)}: ` : ''
  const says = () => {
    if (c.live.value && c.outdated.value)
      return (
        <Note tone="failed" role="status">
          {on}tmag {c.outdated.value} on the computer is older than this page needs. Update it to {minimum} or later.
        </Note>
      )
    if (!failing || !p) return null
    if (unanswered(p) && !long)
      return (
        <Note tone="quiet" role="status">
          {several ? title(c) : 'The computer'} does not answer. Trying again…
        </Note>
      )
    const why = unanswered(p)
      ? `${title(c)} has not answered ${heard ? `since ${clock(heard)}` : 'yet'}.`
      : `${on}${explain(p)}`
    return (
      <Note tone="failed" role="status">
        {why} Trying again…
      </Note>
    )
  }
  const note = says()
  return <Fold open={!!note}>{note}</Fold>
}

// Forgot says why the page forgot a computer while it works with others,
// with the way to pair it again where that is what brings it back.
function Forgot({ n }: { n: Forgotten }) {
  return (
    <Note
      tone="failed"
      role="alert"
      acts={
        <>
          {n.pair && (
            <a class="btn btn-secondary btn-sm" href={hash({ name: 'add' })}>
              Pair it again
            </a>
          )}
          <Button kind="plain" size="sm" onClick={() => (notice.value = null)}>
            Dismiss
          </Button>
        </>
      }
    >
      {n.text}
    </Note>
  )
}

// Later says what became of a start the person left before it ended, and
// where to see it, on the computer it started on at whichever address the
// page keeps of it.
function Later({ l }: { l: NonNullable<typeof later.value> }) {
  const on = l.go && 'at' in l.go && l.of ? holding(l.instance, l.of) : undefined
  const href = l.go && 'at' in l.go && on ? hash({ ...l.go, at: on.name }) : undefined
  return (
    <Note
      role="status"
      acts={
        <>
          {href && (
            <a class="btn btn-secondary btn-sm" href={href} onClick={() => (later.value = null)}>
              {l.label}
            </a>
          )}
          <Button kind="plain" size="sm" onClick={() => (later.value = null)}>
            Dismiss
          </Button>
        </>
      }
    >
      {l.text}
    </Note>
  )
}
