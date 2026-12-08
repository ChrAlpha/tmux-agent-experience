import { useGrow } from './kit/grow'
import './Changes.css'
import { Fragment } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Failure } from '../api'
import type { Computer } from '../computer'
import type { Base, Changed, Session } from '../contract'
import { explain, lost } from '../explain'
import { anchor, type Comment, commentable, type Line, lines, prompt, trusted, where } from '../patch'
import { tilde } from '../places'
import { now } from '../store'
import { ago } from '../view'
import { reveals } from './axiom'
import { Down } from './icons'
import { Button } from './kit/Button'
import { cls } from './kit/cls'
import { Fold } from './kit/Fold'
import { Notice } from './kit/Notice'
import { Paper } from './kit/Paper'
import { Dots, State } from './kit/State'
import { Tag } from './kit/Tag'

// Changes shows what a session's directory changed since its base, where
// its computer compares with one, else against HEAD; each file's patch on
// request, and what the person says of its lines, which goes into the
// session's message as `path:LINE: comment` lines, each with the line it is
// about quoted. The person writes one comment at a time; it is kept in the
// tab until it is added or cancelled, whatever becomes of its file.
export function Changes({ c, id, s, put }: { c: Computer; id: string; s: Session | undefined; put: () => void }) {
  const read = c.changesOf(id).value
  const comments = c.commentsOf(id)
  const writing = c.writingOf(id).value
  const asked = c.askedOf(id)
  const [open, setOpen] = useState<string | null>(writing?.file ?? null)
  const [comparing, setComparing] = useState(false)
  // Once the person compared with a base, the keyboard the form took with
  // it goes to the way to compare with another, whichever of them shows,
  // until a list read since shows; a base tmag refused opens the form
  // again, which takes it. after is how many reads had begun by then.
  const root = useRef<HTMLDivElement>(null)
  const after = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (after.current === null) return
    if (asked.value?.error) {
      after.current = null
      return
    }
    if (!document.activeElement || document.activeElement === document.body) {
      root.current?.querySelector<HTMLElement>('button.other')?.focus({ preventScroll: true })
    }
    if (!asked.value && (read.began ?? 0) > after.current) after.current = null
  })
  if (!read.value) {
    const e = read.error
    return (
      <div class="changes">
        {!e ? (
          <State kind="loading">Reading what its directory changed…</State>
        ) : fleeting(e) ? (
          <State kind="error" title="Not read" action={<Button onClick={() => c.loadChanges(id)}>Read again</Button>}>
            {sentence(e)}
          </State>
        ) : (
          <State title="No changes to show">{sentence(e)}</State>
        )}
      </div>
    )
  }
  const { top, files, truncated, base } = read.value
  const said = comments.value
  const listed = files.length > 0
  // Another base is asked for in a form that opens under what asked for it:
  // the since line, or what shows in place of an empty list. One tmag
  // refused keeps it open, with the ref to change.
  const asking = comparing || !!asked.value?.error
  const toggle = () => {
    if (asked.value?.error) asked.value = null
    setComparing(!asking)
  }
  const done = () => {
    after.current = c.begun
    setComparing(false)
  }
  // A comment being written shows on its line where its file's patch is
  // open, and here otherwise; and so do those said of files no longer listed.
  const apart = writing && (open !== writing.file || !files.some((f) => f.path === writing.file))
  const unlisted = said.filter((x) => !files.some((f) => f.path === x.file))
  return (
    <div class="changes" ref={root}>
      {read.error && <Stale c={c} error={read.error} again={() => c.loadChanges(id)} />}
      {base && <Since c={c} id={id} base={base} listed={listed} asking={asking} toggle={toggle} done={done} />}
      <p class="top" title={top}>
        <bdi>{tilde(top, c.places.value.value?.home)}</bdi>
      </p>
      {apart && <Writing c={c} id={id} w={writing} />}
      {unlisted.length > 0 && (
        <div class="moved">
          <p class="moved-head">Said of files it no longer lists</p>
          {unlisted.map((x, j) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: comments only grow at their end
            <div key={j} class="comment">
              <p class="quote">
                {x.file}:{x.line} {x.code.trimStart()}
              </p>{' '}
              <p class="said">{x.text}</p>
            </div>
          ))}
        </div>
      )}
      {listed ? (
        <ul class="files">
          {files.map((f) => {
            const shown = open === f.path
            return (
              <li key={`${f.status}/${f.path}`} class={shown ? 'open' : undefined}>
                <FileRow f={f} base={base} open={shown} toggle={() => setOpen(shown ? null : f.path)} />
                {shown && <Patch c={c} id={id} s={s} f={f} base={base} />}
              </li>
            )
          })}
        </ul>
      ) : (
        <State
          title={
            !base
              ? 'Nothing changed against HEAD'
              : base.ref === 'HEAD'
                ? 'Nothing uncommitted'
                : `Nothing changed since ${base.ref}`
          }
          action={
            base && (
              <>
                <Button class="other" aria-expanded={asking} onClick={toggle}>
                  Compare with…
                </Button>
                {asking && <BaseForm c={c} id={id} base={base} done={done} />}
              </>
            )
          }
        />
      )}
      {truncated && <p class="muted">tmag lists no more of them.</p>}
      {said.length > 0 && <Put c={c} id={id} base={base} put={put} aside={!!writing} />}
    </div>
  )
}

// fleeting says whether a read failed in a way that reading it again may
// get past: nothing answered, or not in time, rather than tmag refusing it.
const fleeting = (e: Error) => !(e instanceof Failure) || lost(e)

// stop ends what tmag said, which ends in no full stop, as a sentence.
const stop = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`)

// sentence is what kept a read from showing, in the words it came with, as
// a sentence on its own: its first letter raised, a size in MiB.
function sentence(e: Error): string {
  const why = explain(e).replace(/\b(\d+) bytes\b/g, (all, n: string) =>
    Number(n) >= 2 ** 20 ? `${Number((Number(n) / 2 ** 20).toFixed(1))} MiB` : all,
  )
  return stop(why.charAt(0).toUpperCase() + why.slice(1))
}

// reason is why tmag refused something, past the words its code says
// again, as "no base: " says no_base.
function reason(e: Error): string {
  const why = explain(e)
  const words = e instanceof Failure ? `${e.code.replaceAll('_', ' ')}: ` : ''
  return words && why.startsWith(words) ? why.slice(words.length) : why
}

// How a file changed, by the letter that says it: added, modified, deleted,
// of another type, left unresolved by a merge, nothing of it left since the
// base, or not known to git; the kind its letter is drawn as, and the words
// assistive technology reads.
const changes: Record<string, { kind: string; word: string }> = {
  A: { kind: 'added', word: 'new' },
  M: { kind: 'modified', word: 'modified' },
  D: { kind: 'deleted', word: 'deleted' },
  T: { kind: 'modified', word: 'changed type' },
  U: { kind: 'unmerged', word: 'unmerged' },
  '=': { kind: 'same', word: 'no change left' },
  '?': { kind: 'untracked', word: 'untracked' },
}

// unmerged says whether git's two status letters are of a file a merge left
// unresolved.
const unmerged = (status: string) => status.includes('U') || status === 'AA' || status === 'DD'

// letter is how a file changed, in one letter: since the base, where there
// is one, = when nothing of it is left; else as its two status letters
// against HEAD say, ? for a file git does not know, U for one a merge left
// unresolved.
function letter(f: Changed, base: Base | undefined): string {
  if (base) return f.since || '='
  if (f.status.includes('?')) return '?'
  if (unmerged(f.status)) return 'U'
  return [...'ADT'].find((l) => f.status.includes(l)) ?? 'M'
}

// tag says, of a file compared with a base, what HEAD has not committed of
// it: a file git does not know, one a merge left unresolved, and, once HEAD
// made commits since the base, any other with changes of its own.
function tag(f: Changed, base: Base | undefined): string {
  if (!base) return ''
  if (f.status === '??') return 'untracked'
  if (unmerged(f.status)) return 'unmerged'
  return base.commits.length && f.status.trim() ? 'uncommitted' : ''
}

// FileRow is a file's row, which opens its patch: how it changed, its path,
// what HEAD has not committed of it, and its lines added and removed.
function FileRow({ f, base, open, toggle }: { f: Changed; base: Base | undefined; open: boolean; toggle: () => void }) {
  const by = letter(f, base)
  const how = changes[by] ?? { kind: 'modified', word: 'modified' }
  const t = tag(f, base)
  return (
    <button class="file plane-row" type="button" aria-expanded={open} onClick={toggle}>
      <span class={cls('status', how.kind)} aria-hidden="true">
        {by}
      </span>
      <span class="hidden">{how.word} </span>
      <span class="what">
        <Path path={f.path} />
        {t && <Tag>{t}</Tag>}
      </span>
      <Stat f={f} />
      <span class="chevron">
        <Down />
      </span>
    </button>
  )
}

// Path is a file's path from the repository's top: its directory quiet, its
// name in full ink, breaking after a slash where it must.
function Path({ path }: { path: string }) {
  const cut = path.lastIndexOf('/') + 1
  return (
    <span class="path">
      {cut > 0 && (
        <span class="dir">
          {path
            .slice(0, cut - 1)
            .split('/')
            .map((d, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a path's directories are its parts
              <Fragment key={i}>
                {d}/<wbr />
              </Fragment>
            ))}
        </span>
      )}
      <span class="name">{path.slice(cut)}</span>
    </span>
  )
}

// Stat says how a file changed: its lines added and removed, a count of
// none quiet, or why tmag counted none.
function Stat({ f }: { f: Changed }) {
  if (f.filtered) return <span class="stat">filtered</span>
  if (f.binary) return <span class="stat">binary</span>
  if (f.added === undefined) return null
  const removed = f.removed ?? 0
  return (
    <span class="stat">
      <span class={cls('plus', !f.added && 'none')}>+{f.added}</span>{' '}
      <span class={cls('minus', !removed && 'none')}>−{removed}</span>
    </span>
  )
}

// Since names the base the files are compared with and the commits HEAD made
// since it, which the person unfolds; and, over a list, asks for another
// base: a ref they name, or HEAD for what is not committed. Until the list
// shows it, it says so; one tmag refused it says why, with the ref to change,
// and the base before stays. Over an empty list it names no more than its
// commits: what shows in place of the list says the rest, and asks.
function Since({
  c,
  id,
  base,
  listed,
  asking,
  toggle,
  done,
}: {
  c: Computer
  id: string
  base: Base
  listed: boolean
  asking: boolean
  toggle: () => void
  done: () => void
}) {
  const ask = c.askedOf(id).value
  // The commits show unfolded for the base they were unfolded for.
  const [unfolded, setUnfolded] = useState<string | null>(null)
  const shown = unfolded === base.ref
  const made = base.commits.length + (base.earlier_commits ?? 0)
  return (
    <div class="since">
      {(listed || made > 0) && (
        <div class="since-head">
          <h2 class="against">
            {base.ref === 'HEAD' ? (
              'Uncommitted'
            ) : (
              <>
                Since <span class="ref">{base.ref}</span>
              </>
            )}
          </h2>
          {made > 0 && (
            <button
              class="disclose made"
              type="button"
              aria-expanded={shown}
              onClick={() => setUnfolded(shown ? null : base.ref)}
            >
              {made} commit{made === 1 ? '' : 's'}
              <Down />
            </button>
          )}
          {listed && (
            <Button compact kind="neutral" class="other" aria-expanded={asking} onClick={toggle}>
              Compare with…
            </Button>
          )}
        </div>
      )}
      {shown && (
        <Fold>
          <ol class="list commits">
            {base.commits.map((k) => (
              <li key={k.id} class="commit">
                <span class="subject">{k.subject || k.id.slice(0, 12)}</span>
                <span class="sha">{k.id.slice(0, 7)}</span>
                <span class="when">{ago(k.at, now.value)}</span>
              </li>
            ))}
            {!!base.earlier_commits && <li class="commit earlier">and {base.earlier_commits} before them</li>}
          </ol>
        </Fold>
      )}
      {ask && !ask.error && (
        <p class="muted" role="status">
          Comparing with {ask.ref}…
        </p>
      )}
      {asking && listed && <BaseForm c={c} id={id} base={base} done={done} />}
    </div>
  )
}

// BaseForm asks for the ref to compare with, the base's as it opens, or the
// one tmag refused, with why, taking the keyboard with it selected; done
// closes it as it asks for a base.
function BaseForm({ c, id, base, done }: { c: Computer; id: string; base: Base; done: () => void }) {
  const ask = c.askedOf(id).value
  const [ref, setRef] = useState(ask?.error ? ask.ref : base.ref)
  const field = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true })
    field.current?.select()
  }, [])
  const compare = (to: string) => {
    done()
    c.compare(id, to)
  }
  return (
    <form
      class="base"
      onSubmit={(e) => {
        e.preventDefault()
        if (ref.trim()) compare(ref.trim())
      }}
    >
      <input
        ref={field}
        class="field mono"
        aria-label="Base"
        placeholder="A branch, tag or commit"
        autocapitalize="none"
        autocomplete="off"
        spellcheck={false}
        enterkeyhint="go"
        value={ref}
        onInput={(e) => setRef(e.currentTarget.value)}
      />
      {ask?.error && (
        <Notice tone="danger" role="alert">
          Not compared with {ask.ref}: {stop(reason(ask.error))}
        </Notice>
      )}
      <div class="actions">
        <Button onClick={() => compare('HEAD')}>Uncommitted only</Button>
        <Button kind="filled" type="submit" disabled={!ref.trim()}>
          Compare
        </Button>
      </div>
    </form>
  )
}

// Stale says that what shows could not be read again, and reads it again
// where that may get past what kept it from being read; of a computer that
// does not answer, the page's strip says it, and what shows stays as it was.
function Stale({ c, error, again }: { c: Computer; error: Error; again: () => void }) {
  if (!c.live.value) return null
  return (
    <Notice
      tone="danger"
      role="status"
      class="stale"
      actions={
        fleeting(error) && (
          <Button compact onClick={again}>
            Read again
          </Button>
        )
      }
    >
      Not read again: {stop(explain(error))} It shows what was read before.
    </Notice>
  )
}

// Patch is one file's patch, since the commit the list compared with, read
// when it opens and again whenever the watch reports the session, with the
// comments said of its lines, each of which keeps the base it was said on.
// A comment stays with the line it is about as the patch changes under it;
// one whose line cannot be told apart in it any more shows at the patch's
// end, with the line quoted. While a comment is being written, and while
// the patch could not be read again, no other is begun. Git's header of the
// file is left out: the file's row says it, and a patch of no line says why.
function Patch({
  c,
  id,
  s,
  f,
  base,
}: {
  c: Computer
  id: string
  s: Session | undefined
  f: Changed
  base: Base | undefined
}) {
  const file = f.path
  const since = base?.commit
  // biome-ignore lint/correctness/useExhaustiveDependencies: each report of the session reads the patch again
  useEffect(() => c.loadPatch(id, file, since), [c, id, file, since, s])
  const read = c.patchOf(id, file, since).value
  const text = trusted(read.value, since)
  // A patch that compared with another commit than the list, as when HEAD
  // moved between them, shows no line until the list is read again.
  const elsewhere = !!since && !!read.value?.base && read.value.base.commit !== since
  useEffect(() => {
    if (elsewhere) c.loadChanges(id)
  }, [c, id, elsewhere])
  const comments = c.commentsOf(id)
  const writing = c.writingOf(id)
  const mine = writing.value?.file === file ? writing.value : null
  const again = () => c.loadPatch(id, file, since)
  // Until it is first read, the dots of work run along the foot of the
  // file's row; what it shows then unfolds under it.
  if (!read.value && !read.error && !mine) {
    return (
      <p class="reading" role="status">
        <span class="hidden">Reading its patch…</span>
        <Dots />
      </p>
    )
  }
  if (text === undefined) {
    return (
      <Fold>
        {read.error && !read.value ? (
          fleeting(read.error) ? (
            <Notice
              tone="danger"
              role="status"
              class="unread"
              actions={
                <Button compact onClick={again}>
                  Read again
                </Button>
              }
            >
              Its patch was not read: {stop(explain(read.error))}
            </Notice>
          ) : (
            <p class="muted">{sentence(read.error)}</p>
          )
        ) : (
          <p class="muted">
            {elsewhere
              ? 'Its base moved since the list was read: reading what changed again…'
              : read.value
                ? 'tmag on this computer does not say what this patch compares with: update it to see its lines.'
                : 'Reading its patch…'}
          </p>
        )}
        {mine && <Writing c={c} id={id} w={mine} />}
      </Fold>
    )
  }
  const rows = lines(text)
  const placed = new Map<number, Comment[]>()
  const moved: Comment[] = []
  for (const x of comments.value) {
    if (x.file !== file) continue
    const i = where(rows, x)
    if (i < 0) moved.push(x)
    else placed.set(i, [...(placed.get(i) ?? []), x])
  }
  const editing = mine ? where(rows, mine) : -1
  const begins = !writing.value && !read.error
  // One gutter, as wide as the largest number it holds.
  const widest = rows.reduce((n, l) => Math.max(n, l.new ?? l.old ?? 0), 0)
  return (
    <Fold>
      <div class="patch" style={{ '--numbers': `${String(widest).length}ch` }}>
        {read.error && <Stale c={c} error={read.error} again={again} />}
        {rows.every((l) => l.kind === 'header') && <p class="nothing">{nothing(f, base)}</p>}
        {rows.map((l, i) => {
          if (l.kind === 'header') return null
          if (l.kind === 'hunk') {
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a patch's lines are its rows
              <p key={i} class="hunk">
                {l.text}
              </p>
            )
          }
          const a = begins ? anchor(rows, i) : undefined
          const body = commentable(l) ? <Code l={l} /> : <span class="code">{l.text}</span>
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: a patch's lines are its rows
            <div key={i}>
              {a ? (
                <button
                  class={cls('line', l.kind)}
                  type="button"
                  onClick={() => (writing.value = { ...a, file, text: '', ...(base ? { since: base.ref } : {}) })}
                >
                  {body}
                </button>
              ) : (
                <div class={cls('line', l.kind)}>{body}</div>
              )}
              {placed.get(i)?.map((x, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a line's comments only grow at its end
                <p key={j} class="comment">
                  {x.text}
                </p>
              ))}
              {editing === i && <Say c={c} id={id} />}
            </div>
          )
        })}
        {(moved.length > 0 || (mine && editing < 0)) && (
          <div class="moved">
            <p class="moved-head">Said of lines that changed since</p>
            {moved.map((x, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: comments only grow at their end
              <div key={j} class="comment">
                <p class="quote">{x.code.trimStart()}</p> <p class="said">{x.text}</p>
              </div>
            ))}
            {mine && editing < 0 && (
              <>
                <p class="quote">{mine.code.trimStart()}</p>
                <Say c={c} id={id} />
              </>
            )}
          </div>
        )}
      </div>
    </Fold>
  )
}

// nothing says why a file's patch shows no line: nothing of it differs from
// the base now, it is binary, or it is, or was, empty.
function nothing(f: Changed, base: Base | undefined): string {
  if (base && !f.since) return `Nothing of it differs from ${base.ref} now.`
  if (f.binary) return 'tmag shows no lines of a binary file.'
  const by = letter(f, base)
  if (by === 'A' || by === '?') return 'It is empty.'
  if (by === 'D') return 'It was empty.'
  return 'No line of it changed.'
}

// spaced is a line as it shows: each tab the spaces that take it to the next
// of every four columns. A tab would stop counting from the edge of the
// line's box, which its hanging indent moves away from where it begins.
function spaced(text: string): string {
  if (!text.includes('\t')) return text
  let out = ''
  let column = 0
  for (const ch of text) {
    const n = ch === '\t' ? 4 - (column % 4) : 1
    out += ch === '\t' ? ' '.repeat(n) : ch
    column += n
  }
  return out
}

// Code is a line of a hunk: its number in the file, the work tree's or, for
// a line removed, the base's; what became of it, for assistive technology,
// which reads no colour; and the line, whose continuations hang two columns
// in from its own indentation, up to a dozen columns, so that the gutter
// stays clear.
function Code({ l }: { l: Line }) {
  const text = spaced(l.text)
  const hang = Math.min(text.length - text.replace(/^ +/, '').length, 12)
  return (
    <>
      <span class="no">{l.new ?? l.old}</span>
      {l.kind !== 'context' && <span class="hidden"> {l.kind}:</span>}
      <span class="code" style={hang ? { '--hang': `${hang}ch` } : undefined}>
        {text}
      </span>
    </>
  )
}

// Writing is the comment being written where its line does not show: the
// file and line it is about, the line quoted, and the box it is written in.
function Writing({ c, id, w }: { c: Computer; id: string; w: Comment }) {
  return (
    <div class="moved">
      <p class="moved-head">
        Writing on {w.file}:{w.line}
      </p>
      <p class="quote">{w.code.trimStart()}</p>
      <Say c={c} id={id} />
    </div>
  )
}

// reveal scrolls what scrolls, and nothing around it, so that a box shows
// whole between what stays over it: the bar, with the row of the file the
// box is in, which sticks right under the bar while its patch scrolls; and
// the dock. Its top shows first, where it is taller than the room between.
function reveal(box: HTMLElement) {
  const scroller = box.closest<HTMLElement>('.scroll')
  if (!scroller) return
  const view = scroller.getBoundingClientRect()
  const padded = getComputedStyle(scroller)
  const row = box.closest('.files > li')?.querySelector(':scope > .file')?.getBoundingClientRect().height ?? 0
  const top = view.top + Number.parseFloat(padded.scrollPaddingTop) + row
  const bottom = view.bottom - Number.parseFloat(padded.scrollPaddingBottom)
  const at = box.getBoundingClientRect()
  if (at.bottom > bottom) scroller.scrollTop += Math.min(at.bottom - bottom, at.top - top)
  else if (at.top < top) scroller.scrollTop -= top - at.top
}

// rowOf is the row of a file in a list of changes, where it is listed.
const rowOf = (list: Element | null | undefined, file: string) =>
  [...(list?.querySelectorAll<HTMLElement>('.files > li > .file') ?? [])].find(
    (row) => row.querySelector('.path')?.textContent === file,
  )

// Say is the box the comment being written is written in: Add keeps it with
// the others, Cancel drops it, and either gives the keyboard back to the
// line it is about, where it shows, else to its file's row. It takes the
// keyboard as it opens, and comes into sight whole, again as a keyboard
// shrinks the screen while it is written; it grows with what it holds.
function Say({ c, id }: { c: Computer; id: string }) {
  const writing = c.writingOf(id)
  const comments = c.commentsOf(id)
  const form = useRef<HTMLFormElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const w = writing.value
  const text = w?.text ?? ''
  useLayoutEffect(() => {
    const box = form.current
    const el = field.current
    const scroller = box?.closest('.scroll')
    if (!box || !el || !scroller) return
    el.focus({ preventScroll: true })
    const show = () => document.activeElement === el && reveal(box)
    show()
    const sizes = new ResizeObserver(show)
    sizes.observe(scroller)
    return () => sizes.disconnect()
  }, [])
  useGrow(field, text)
  if (!w) return null
  const done = (add: boolean) => {
    if (add && w.text.trim()) comments.value = [...comments.value, w]
    const around = form.current?.parentElement
    const list = form.current?.closest('.changes')
    writing.value = null
    requestAnimationFrame(() => {
      const line = around?.isConnected ? around.querySelector<HTMLElement>(':scope > button.line') : null
      const back = line ?? rowOf(list, w.file)
      back?.focus({ preventScroll: true })
    })
  }
  return (
    <form
      ref={form}
      class="say"
      onSubmit={(e) => {
        e.preventDefault()
        done(true)
      }}
    >
      <textarea
        ref={field}
        class="field"
        aria-label="Comment"
        rows={2}
        placeholder="What to say of this line"
        value={text}
        onInput={(e) => (writing.value = { ...w, text: e.currentTarget.value })}
        onKeyDown={(e) => {
          // With a keyboard of its own, Enter adds and Shift+Enter starts a
          // line, as in the message; a phone's Enter starts a line.
          const adds = e.metaKey || e.ctrlKey || (reveals && !e.shiftKey && !e.isComposing)
          if (e.key === 'Enter' && adds && text.trim()) {
            e.preventDefault()
            done(true)
          }
        }}
      />
      <div class="actions">
        <Button onClick={() => done(false)}>Cancel</Button>
        <Button kind="filled" type="submit" disabled={!text.trim()}>
          Add
        </Button>
      </div>
    </form>
  )
}

// Put holds the comments that wait to go into the session's message, over
// the dock as the list scrolls, and in their place at the list's end while
// another is written, which needs the room: put there numbered as their
// files' patches have their lines now, after what the message holds, or
// discarded once the person confirms it, the keyboard on Keep.
function Put({
  c,
  id,
  base,
  put,
  aside,
}: {
  c: Computer
  id: string
  base: Base | undefined
  put: () => void
  aside: boolean
}) {
  const comments = c.commentsOf(id)
  const [asking, setAsking] = useState(false)
  // Asking takes the keyboard to Keep, and Keep gives it back to Discard.
  const box = useRef<HTMLDivElement>(null)
  const before = useRef(asking)
  useLayoutEffect(() => {
    if (asking !== before.current) {
      box.current?.querySelector<HTMLElement>(asking ? '[data-safe]' : '.neutral')?.focus({ preventScroll: true })
    }
    before.current = asking
  }, [asking])
  const n = comments.value.length
  return (
    <Paper depth={6} class={cls('put', aside && 'aside')}>
      <div ref={box} class={cls('put-in', asking && 'asking')}>
        {asking ? (
          <>
            <p class="count">{n === 1 ? 'The comment goes for good.' : `The ${n} comments go for good.`}</p>
            <div class="actions">
              <Button data-safe onClick={() => setAsking(false)}>
                Keep
              </Button>
              <Button kind="danger" onClick={() => (comments.value = [])}>
                Discard
              </Button>
            </div>
          </>
        ) : (
          <>
            <span class="count">
              {n} comment{n === 1 ? '' : 's'}
            </span>
            <Button kind="neutral" onClick={() => setAsking(true)}>
              Discard
            </Button>
            <Button
              kind="filled"
              onClick={() => {
                const draft = c.draftOf(id)
                const rowsOf = (file: string) =>
                  lines(trusted(c.patchOf(id, file, base?.commit).value.value, base?.commit) ?? '')
                const note = prompt(comments.value, rowsOf, base?.ref)
                draft.value = draft.value ? `${draft.value}\n\n${note}` : note
                comments.value = []
                put()
              }}
            >
              Put in the message
            </Button>
          </>
        )}
      </div>
    </Paper>
  )
}
