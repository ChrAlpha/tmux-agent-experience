import { Fragment } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Computer } from '../../computer'
import type { Request, Session } from '../../contract'
import { explain } from '../../explain'
import { tilde } from '../../places'
import {
  type Answer,
  asked,
  described,
  type Excerpt,
  excerpt,
  fields,
  pick,
  plan,
  type Question,
  shown,
  unanswerable,
  unanswered,
} from '../../requests'
import { workingFor } from '../../view'
import { cls } from '../kit/cls'
import { Fold } from '../kit/Fold'
import { Glyph } from '../kit/Glyph'
import { Icon } from '../kit/Icon'
import { Called } from '../naming'
import { Arrive, In, useArrival } from './arrive'
import type { Decisions } from './Decision'
import { Markdown } from './Markdown'

// kindOf names what a request asks, in the eyebrow over it.
function kindOf(r: Request, questions: number) {
  if (r.kind === 'question') return questions > 1 ? `${questions} questions` : 'question'
  if (r.kind === 'plan') return 'plan'
  return r.tool || 'permission'
}

// Ask is a request the session waits on, as what it asks in its turn: the
// plan as the agent wrote it, its questions with their options to pick, or
// what a tool would run or change, where, and who waits on it, which comes
// in once it is read. The one the bar decides is marked; another becomes it
// once the person reaches for it.
export function Ask({
  c,
  s,
  r,
  d,
  selected,
}: {
  c: Computer
  s: Session
  r: Request
  d: Decisions
  selected: boolean
}) {
  const doc = c.requestOf(r.id).value
  const input = doc.value?.input
  const qs = r.kind === 'question' ? asked(input) : undefined
  const at = d.open.indexOf(r)
  const stranded = unanswerable(doc.error)
  // Why it was not read, where the page's own line does not say it, as it
  // does of a computer that does not answer.
  const unread = !stranded && c.live.value && doc.error
  const choose = () => selected || d.choose(r.id)
  const a = useArrival()
  let body = null
  if (r.kind === 'plan') {
    const p = plan(input)
    body = p ? <Markdown class="plan" src={p} /> : <Reading doc={doc} what="plan" />
  } else if (r.kind === 'question') {
    body = qs ? (
      <Questions
        qs={qs}
        given={d.answersOf(r)}
        disabled={!d.answerable || stranded}
        set={(i, a) => d.answer(r, i, a)}
      />
    ) : (
      <Reading doc={doc} what="question" />
    )
  } else body = input ? <Permission c={c} s={s} input={input} /> : <Reading doc={doc} what="request" />
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: its eyebrow's button takes the keys
    <section
      class={cls('ask', selected && 'is-sel', a.fresh && 'is-in')}
      data-request={r.id}
      aria-label={`What it asks${d.open.length > 1 ? `, ${at + 1} of ${d.open.length}` : ''}`}
      onClick={selected ? undefined : choose}
    >
      <p class="ask-tag">
        {selected ? <Glyph kind="blocked" label={false} /> : <span class="ask-dot" aria-hidden="true" />}
        {selected ? (
          <span>Asks{d.open.length > 1 && ` · ${at + 1} of ${d.open.length}`}</span>
        ) : (
          <button type="button" class="ask-pick" onClick={choose}>
            Asks · {at + 1} of {d.open.length}
          </button>
        )}
        <span class="ask-kind">
          · {kindOf(r, qs?.length ?? 0)}
          {r.agent && ' · a subagent'}
        </span>
      </p>
      {unread && <p class="ask-cap is-error">{explain(unread)}</p>}
      <Arrive.Provider value={a.within}>
        <In key={body.type === Reading ? 'reading' : 'read'}>{body}</In>
      </Arrive.Provider>
    </section>
  )
}

// Reading says a request's input is on its way, or that the page cannot
// show it, where its terminal still can.
function Reading({ doc, what }: { doc: { value?: unknown; error?: Error }; what: string }) {
  return <p class="ask-why">{doc.value || doc.error ? 'Answer it in its terminal.' : `Reading the ${what}…`}</p>
}

// Permission is what a tool would do: what it says it is for, then the
// command or address it runs, the lines an edit takes out and puts in, or
// the words its input holds; where it runs, and who waits on it; and all of
// its input a press away.
function Permission({ c, s, input }: { c: Computer; s: Session; input: Record<string, unknown> }) {
  const [full, setFull] = useState(false)
  const why = described(input)
  const ex = excerpt(input)
  const what = shown(input)
  const words = ex || what ? [] : fields(input)
  const waiting = workingFor(c.view.value, s)
  const home = c.places.value.value?.home
  return (
    <>
      {why && <p class="ask-why">{why}</p>}
      {ex ? (
        <Edit ex={ex} home={home} />
      ) : what ? (
        <pre class="ask-cmd">{what}</pre>
      ) : (
        words.length > 0 && (
          <dl class="kv">
            {words.map(([k, v]) => (
              <Fragment key={k}>
                <dt>{k}</dt>
                <dd class="mono">{v}</dd>
              </Fragment>
            ))}
          </dl>
        )
      )}
      {(s.cwd || waiting.length > 0) && (
        <p class="ask-cap">
          {s.cwd && <span class="mono">{tilde(s.cwd, home)}</span>}
          {s.cwd && waiting.length > 0 && ' · '}
          {waiting.length > 0 && (
            <>
              <b>
                {waiting.map((t, i) => (
                  <Fragment key={`${t.s.agent}/${t.s.id}`}>
                    {i > 0 && ', '}
                    <Called c={c} s={t.s} here={s} />
                  </Fragment>
                ))}
              </b>{' '}
              {waiting.length === 1 ? 'waits' : 'wait'} on this
            </>
          )}
        </p>
      )}
      <button type="button" class="ask-full" aria-expanded={full} onClick={() => setFull(!full)}>
        Full input
        <Icon name="chev-d" size="sm" />
      </button>
      <Fold open={full}>
        <pre class="ask-json">{JSON.stringify(input, null, 2)}</pre>
      </Fold>
    </>
  )
}

// Edit is an excerpt of what an edit takes out of a file and puts in, or of
// what a write writes into one.
function Edit({ ex, home }: { ex: Excerpt; home: string | undefined }) {
  return (
    <>
      <p class="ask-path">
        <Icon name="file" size="sm" />
        <span class="mono">{tilde(ex.path, home)}</span>
        <span class="ask-ex">{ex.whole ? 'new content' : 'excerpt'}</span>
      </p>
      <div class="diff diff-mini">
        {ex.lines.map((l, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: an excerpt's lines keep their places
          <div key={i} class={cls('dl', l.kind === 'added' ? 'dl-a' : 'dl-d')}>
            <span class="mk" aria-hidden="true">
              {l.kind === 'added' ? '+' : '−'}
            </span>
            <code class="dc">{l.text || ' '}</code>
          </div>
        ))}
      </div>
      {ex.more > 0 && (
        <p class="ask-cap">
          {ex.more} more line{ex.more === 1 ? '' : 's'}
        </p>
      )}
    </>
  )
}

// Questions are what an agent asks with options: one picked, or several
// where it allows, or an answer in the person's own words, Other…, in the
// place of one or beside several. Each needs an answer before the bar
// submits them.
function Questions({
  qs,
  given,
  disabled,
  set,
}: {
  qs: readonly Question[]
  given: readonly Answer[]
  disabled: boolean
  set: (question: number, a: Answer) => void
}) {
  return (
    <>
      {qs.map((q, i) => {
        const a = given[i] ?? unanswered
        const many = !!q.multiSelect
        // Each option is a radio or a checkbox, both checked or not.
        const role = many ? 'checkbox' : 'radio'
        return (
          <fieldset key={q.question} class="q" disabled={disabled}>
            <legend class="q-h">
              {q.header && <span class="chip-h">{q.header}</span>}
              <span>{q.question}</span>
              {many && <span class="q-multi">choose any</span>}
            </legend>
            <div class="opts">
              {q.options?.map((o) => {
                const on = a.picked.includes(o.label)
                return (
                  // biome-ignore lint/a11y/useAriaPropsSupportedByRole: its role is a radio's or a checkbox's
                  <button
                    key={o.label}
                    type="button"
                    role={role}
                    aria-checked={on}
                    class={cls('opt', many && 'opt-multi', on && 'is-on')}
                    onClick={() => set(i, pick(q, a, o.label))}
                  >
                    <span class="opt-mark" aria-hidden="true">
                      {many && <Icon name="check" size="xs" />}
                    </span>
                    <span class="opt-body">
                      <span class="opt-label">{o.label}</span>
                      {o.description && <span class="opt-desc">{o.description}</span>}
                    </span>
                  </button>
                )
              })}
              {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: its role is a radio's or a checkbox's */}
              <button
                type="button"
                role={role}
                aria-checked={a.other !== null}
                class={cls('opt', many && 'opt-multi', a.other !== null && 'is-on')}
                onClick={() => set(i, pick(q, a, null))}
              >
                <span class="opt-mark" aria-hidden="true">
                  {many && <Icon name="check" size="xs" />}
                </span>
                <span class="opt-body">
                  <span class="opt-label">Other…</span>
                  <span class="opt-desc">Answer in your own words</span>
                </span>
              </button>
            </div>
            <Fold open={a.other !== null}>
              <Other value={a.other ?? ''} set={(other) => set(i, { ...a, other })} />
            </Fold>
          </fieldset>
        )
      })}
    </>
  )
}

// Other is the field for an answer in the person's own words, which takes
// the keyboard as it opens.
function Other({ value, set }: { value: string; set: (text: string) => void }) {
  const field = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => field.current?.focus({ preventScroll: true }), [])
  return (
    <input
      ref={field}
      class="field other-field"
      aria-label="Other answer"
      placeholder="Your answer"
      value={value}
      onInput={(e) => set(e.currentTarget.value)}
    />
  )
}
