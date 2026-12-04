import './Requests.css'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Computer } from '../computer'
import type { Request, Session } from '../contract'
import { answered, explain } from '../explain'
import { ask, asked, described, permission, type Question, shown, unanswerable } from '../requests'
import { hash } from '../route'
import { nextAfter } from '../store'
import { can } from '../view'
import { type Decide, Decision } from './Decision'
import { Down } from './icons'
import { useAction } from './kit/action'
import { Button } from './kit/Button'
import { cls } from './kit/cls'
import { Notice } from './kit/Notice'
import { Paper } from './kit/Paper'
import { say } from './kit/Snackbar'
import { Markdown } from './Markdown'

// Requests shows a card for each request the session waits on that this page
// has not answered. A card keeps what is typed in it while the watch reports
// the session again. The request a link named comes into view, marked; one
// no longer open says so. Folded, as over a screen or a patch, they take one
// line until the person shows them.
export function Requests({
  c,
  s,
  focus,
  folded = false,
  open: openScreen,
}: {
  c: Computer
  s: Session
  focus?: string
  folded?: boolean
  /** Opens the session's screen, where the agent's own dialog waits. */
  open: () => void
}) {
  const [shown, setShown] = useState(false)
  const decided = c.decided.value
  const open = s.state === 'blocked' ? s.requests.filter((r) => !decided.has(r.id)) : []
  const gone = !!focus && !open.some((r) => r.id === focus)
  // The request a link named stays in view as the cards before it read
  // what they ask and grow, until the person scrolls them.
  const cards = useRef<HTMLDivElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: the cards it watches come and go with the open requests
  useLayoutEffect(() => {
    const el = cards.current
    if (!el || !focus) return
    let moved = false
    const keep = () => moved || el.querySelector('.card.focus')?.scrollIntoView({ block: 'nearest' })
    const grown = new ResizeObserver(keep)
    for (const card of el.querySelectorAll('.card')) grown.observe(card)
    const scrolled = () => {
      moved = true
    }
    el.addEventListener('touchmove', scrolled, { passive: true })
    el.addEventListener('wheel', scrolled, { passive: true })
    keep()
    return () => {
      grown.disconnect()
      el.removeEventListener('touchmove', scrolled)
      el.removeEventListener('wheel', scrolled)
    }
  }, [focus, open.length])
  if (!open.length && !gone) return null
  const fold = folded && !!open.length
  const first = open[0]
  return (
    <div class="cards" ref={cards}>
      {fold && first && (
        <Paper edge="needs" class="fold-bar">
          <button class="fold" type="button" aria-expanded={shown} onClick={() => setShown(!shown)}>
            <span class="ask">{open.length > 1 ? `${open.length} requests wait` : ask(first)}</span>
            <Down />
          </button>
        </Paper>
      )}
      <div class="card-list" hidden={fold && !shown}>
        {gone && <p class="card muted">The request this link names is no longer open.</p>}
        {open.map((r) => (
          <Card key={r.id} c={c} s={s} r={r} focus={r.id === focus} openScreen={openScreen} />
        ))}
      </div>
    </div>
  )
}

// kindOf names what a request asks, over its title: a permission's tool,
// where its title does not already name it.
const kindOf = (r: Request, titled: boolean) =>
  r.kind === 'question'
    ? 'Question'
    : r.kind === 'plan'
      ? 'Plan'
      : r.tool && titled
        ? `Permission · ${r.tool}`
        : 'Permission'

function Card({
  c,
  s,
  r,
  focus,
  openScreen,
}: {
  c: Computer
  s: Session
  r: Request
  focus: boolean
  openScreen: () => void
}) {
  // A request is read again whenever the watch reports its session, where
  // its computer serves requests.
  useEffect(() => {
    if (c.can('request')) c.loadRequest(s.id, r.id)
  }, [c, s, r.id])
  const doc = c.requestOf(r.id).value
  const input = doc.value?.input
  const action = useAction()
  const decide: Decide = (decision, extra = {}) =>
    void action
      .run('answer', () => c.act({ verb: 'answer', target: s.id, request: r.id, decision, ...extra }))
      .then((ok) => {
        if (!ok) return
        // In the café loop of answering, the next that waits is a tap away.
        const next = nextAfter(c, s.id)
        say(
          answered(r, decision, extra.answers),
          false,
          next ? { label: 'Next', href: hash({ name: 'session', at: next.c.name, id: next.s.id }) } : undefined,
        )
      })

  const live = c.live.value
  // Nothing on the computer can carry an answer to it any more: the agent's
  // own dialog still waits, on its screen.
  const stranded = unanswerable(doc.error) || unanswerable(action.error && doc.error)
  const answerable = can(s, 'answer') && c.can('answer') && !stranded
  // Why it was not read, where the page's strip does not say it, as it does
  // of a computer that does not answer.
  const unread = !stranded && live && doc.error
  const questions = r.kind === 'question' ? asked(input) : undefined
  // The thing to decide: a question's own words, which a question the page
  // could not read has none of; what a permission is for; a plan.
  const heading =
    r.kind === 'question' ? questions?.[0]?.question : r.kind === 'plan' ? ask(r) : (described(input) ?? ask(r))
  let body = null
  if (stranded) {
    body = (
      <Notice
        tone="needs"
        actions={
          <Button kind="filled" compact onClick={openScreen}>
            Open its screen
          </Button>
        }
      >
        tmag can no longer answer this from here. It still asks on its screen: answer it there.
      </Notice>
    )
  } else if (r.kind === 'question' && answerable) {
    body = questions ? (
      <Questions questions={questions} busy={action.busy || !live} decide={decide} />
    ) : (
      <p class="muted">{doc.value || doc.error ? 'Answer it in its terminal.' : 'Reading the question…'}</p>
    )
  } else {
    body = (
      <>
        <What r={r} input={input} />
        {answerable ? (
          <Decision plan={r.kind === 'plan'} busy={action.busy || !live} decide={decide} reason />
        ) : (
          <p class="muted">Answer it in its terminal.</p>
        )}
      </>
    )
  }

  return (
    <Paper edge="needs" class={cls('card', focus && 'focus')}>
      <p class="overline">
        {kindOf(r, permission(r) && !!described(input))}
        {r.agent && ' · subagent'}
      </p>
      {heading && <h2>{heading}</h2>}
      {unread && <p class="muted">{explain(unread)}</p>}
      {body}
      {action.error && !stranded && (
        <p class="error" role="alert">
          {action.error}
        </p>
      )}
    </Paper>
  )
}

// What shows what a permission or a plan asks for: the plan, or the tool's
// input, the command or what it touches first.
function What({ r, input }: { r: Request; input: Record<string, unknown> | undefined }) {
  if (!input || r.kind === 'question') return null
  if (r.kind === 'plan' && typeof input.plan === 'string') return <Markdown class="plan" src={input.plan} say={say} />
  const what = permission(r) ? shown(input) : undefined
  return (
    <div class="asks">
      {what && <pre>{what}</pre>}
      <details>
        <summary>
          Full input
          <Down />
        </summary>
        <pre>{JSON.stringify(input, null, 2)}</pre>
      </details>
    </div>
  )
}

// Questions are what an agent asks with options: one picked, or several
// where it allows, or an answer of the person's own; each is answered. To
// decline them is to send the agent a refusal, which Decline… asks a reason
// for first, as Deny… does.
function Questions({ questions, busy, decide }: { questions: Question[]; busy: boolean; decide: Decide }) {
  const [chosen, setChosen] = useState<string[][]>(() => questions.map(() => []))
  const [other, setOther] = useState<string[]>(() => questions.map(() => ''))
  const [missing, setMissing] = useState(false)
  const [declining, setDeclining] = useState(false)
  const [why, setWhy] = useState('')
  const decline = () => decide('deny', why.trim() ? { message: why.trim() } : {})

  const pick = (at: number, label: string, many: boolean | undefined) =>
    setChosen((all) =>
      all.map((c, i) => {
        if (i !== at) return c
        if (!many) return [label]
        return c.includes(label) ? c.filter((l) => l !== label) : [...c, label]
      }),
    )

  // Every question needs an answer: the one written, or the options picked.
  const submit = () => {
    const answers: Record<string, string> = {}
    for (const [i, q] of questions.entries()) {
      const answer = other[i]?.trim() || chosen[i]?.join(', ')
      if (!answer) {
        setMissing(true)
        return
      }
      answers[q.question] = answer
    }
    setMissing(false)
    decide('allow', { answers })
  }

  return (
    <>
      {questions.map((q, i) => (
        <fieldset key={q.question} disabled={busy} class="question">
          <legend class={cls(i === 0 && questions.length === 1 && 'hidden')}>
            {q.header && <span class="tag">{q.header}</span>}
            {q.question}
          </legend>
          {q.options?.map((o) => {
            const on = chosen[i]?.includes(o.label) ?? false
            return (
              <button
                key={o.label}
                type="button"
                class={cls('option', q.multiSelect ? 'many' : 'one', on && 'on')}
                aria-pressed={on}
                onClick={() => pick(i, o.label, q.multiSelect)}
              >
                <span class="mark" aria-hidden="true" />
                <span class="option-text">
                  <strong>{o.label}</strong>
                  {o.description && <small>{o.description}</small>}
                </span>
              </button>
            )
          })}
          <input
            class="field other"
            aria-label="Other answer"
            placeholder="Another answer"
            value={other[i]}
            onInput={(e) => {
              const value = e.currentTarget.value
              setOther((all) => all.map((o, j) => (j === i ? value : o)))
            }}
          />
        </fieldset>
      ))}
      {missing && (
        <p class="error" role="alert">
          Answer each question.
        </p>
      )}
      {declining ? (
        <div class="decision denying">
          <input
            class="field reason"
            aria-label="Reason"
            placeholder="Why not (optional)"
            value={why}
            disabled={busy}
            onInput={(e) => setWhy(e.currentTarget.value)}
            onKeyDown={(e) => e.key === 'Enter' && decline()}
          />
          <div class="actions">
            <Button disabled={busy} onClick={() => setDeclining(false)}>
              Back
            </Button>
            <Button kind="filled" disabled={busy} onClick={decline}>
              Decline
            </Button>
          </div>
        </div>
      ) : (
        <div class="actions">
          <Button disabled={busy} onClick={() => setDeclining(true)}>
            Decline…
          </Button>
          <Button kind="filled" disabled={busy} onClick={submit}>
            Answer
          </Button>
        </div>
      )}
    </>
  )
}
