import { Fragment, type RefObject } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Failure } from '../../api'
import type { Computer, Where } from '../../computer'
import type { Base, Changed } from '../../contract'
import { explain, lost } from '../../explain'
import { tokens } from '../../markdown'
import { anchor, type Comment, commentable, type Line, lines, trusted, where } from '../../patch'
import { coarse, wide } from '../frame'
import { Button } from '../kit/Button'
import { cls } from '../kit/cls'
import { Fold } from '../kit/Fold'
import { focusOn } from '../kit/focus'
import { useGrow } from '../kit/grow'
import { Icon } from '../kit/Icon'
import { hang, lang, nothing, spaced, split } from './files'

/**
 * Where a list of changes and its files' patches are read, on computer c:
 * a session's directory, whose lines the person comments on, or a place
 * agents left.
 */
export interface Source {
  c: Computer
  where: Where
  /** What changes as the patches that show are to be read again: the session at each report, the list at each read. */
  stamp: unknown
}

/** The session whose lines take comments, where changes are a session's. */
export const sessionOf = (src: Source) => (typeof src.where === 'string' ? src.where : undefined)

// fleeting says whether a read failed in a way that reading it again may
// get past: nothing answered, or not in time, rather than tmag refusing it.
export const fleeting = (e: Error) => !(e instanceof Failure) || lost(e)

// stop ends what tmag said, which ends in no full stop, as a sentence.
export const stop = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`)

// sentence is what kept a read from showing, in the words it came with, as
// a sentence on its own: its first letter raised, a size in MiB.
export function sentence(e: Error): string {
  const why = explain(e).replace(/\b(\d+) bytes\b/g, (all, n: string) =>
    Number(n) >= 2 ** 20 ? `${Number((Number(n) / 2 ** 20).toFixed(1))} MiB` : all,
  )
  return stop(why.charAt(0).toUpperCase() + why.slice(1))
}

// play has an element play the animation a class of it names, from its
// start again where it still plays, and drops the class once it played.
export function play(el: HTMLElement | null | undefined, name: string) {
  if (!el) return
  el.classList.remove(name)
  void el.offsetWidth
  el.classList.add(name)
  const end = (e: AnimationEvent) => {
    if (e.target !== el) return
    el.classList.remove(name)
    el.removeEventListener('animationend', end)
  }
  el.addEventListener('animationend', end)
}

/** Marks where the person landed, a file they went to or a comment they added, with a tint that fades. */
export const flash = (el: HTMLElement | null | undefined) => play(el, 'is-flash')

// Note is a line that says what became of a read, with what may be done
// about it.
export function Note({
  children,
  action,
  class: name,
}: {
  children: preact.ComponentChildren
  action?: preact.ComponentChildren
  class?: string
}) {
  return (
    <div class={cls('ch-note', name)} role="status">
      <Icon name="info" size="sm" />
      <span class="ch-note-t">{children}</span>
      {action}
    </div>
  )
}

// Stale says that what shows could not be read again, and reads it again
// where that may get past what kept it from being read; of a computer that
// does not answer, the page's notices say it, and what shows stays as it
// was.
export function Stale({ c, error, again }: { c: Computer; error: Error; again: () => void }) {
  if (!c.live.value) return null
  return (
    <Note
      class="is-stale"
      action={
        fleeting(error) && (
          <Button size="sm" onClick={again}>
            Read again
          </Button>
        )
      }
    >
      Not read again: {stop(explain(error))} It shows what was read before.
    </Note>
  )
}

// useNear says whether an element is in sight of what scrolls it, or near
// enough to come into it soon: beside the list, where every file's patch
// follows the one before, one is read as its file comes near; on a phone,
// which shows one file at a time, it always is. A page drawn for the other
// layout is drawn anew.
export function useNear(el: RefObject<HTMLElement | null>): boolean {
  const desk = wide.value
  const [near, setNear] = useState(false)
  useEffect(() => {
    const at = el.current
    if (!wide.value || !at) return
    const sight = new IntersectionObserver((seen) => setNear(!!seen.at(-1)?.isIntersecting), {
      root: at.closest('.lens-pane, .p-body'),
      rootMargin: '480px 0px',
    })
    sight.observe(at)
    return () => sight.disconnect()
  }, [el])
  return !desk || near
}

// Patch is one file's patch, since the commit the list compared with, read
// once it comes near and again with each stamp while it is near, with the
// comments said of its lines, each of which keeps the base it was said on.
// A comment stays with the line it is about as the patch changes under it;
// one whose line cannot be told apart in it any more shows at the patch's
// end, with the line quoted. The box a comment is written in grows out of
// its line and folds back into it; while one is being written, and while
// the patch could not be read again, no other is begun. Git's header of
// the file is left out: the file's head says it, and a patch of no line
// says why. Beside the list its lines keep their width and scroll
// sideways; on a phone they wrap, each continuation hanging two columns in
// from the line's own indentation.
export function Patch({ src, f, base, near }: { src: Source; f: Changed; base: Base | undefined; near: boolean }) {
  const { c } = src
  const id = sessionOf(src)
  const file = f.path
  const since = base?.commit
  const read = c.patchOf(src.where, file, since).value
  // What a read was last asked for: the stamp and the base it was read with.
  const asked = useRef<{ stamp: unknown; since?: string } | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: each stamp while it is near reads the patch again
  useEffect(() => {
    const last = asked.current
    if (!near || (last && last.stamp === src.stamp && last.since === since)) return
    asked.current = { stamp: src.stamp, since }
    c.loadPatch(src.where, file, since)
  }, [near, src.stamp, since, file])
  const text = trusted(read.value, since)
  // A patch that compared with another commit than the list, as when HEAD
  // moved between them, shows no line until the list is read again.
  const elsewhere = !!since && !!read.value?.base && read.value.base.commit !== since
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list is read again once, as the patch shows it moved
  useEffect(() => {
    if (elsewhere) c.loadChanges(src.where)
  }, [elsewhere])
  const writing = id ? c.writingOf(id) : undefined
  const mine = writing?.value?.file === file ? writing.value : null
  const rows = text === undefined ? [] : lines(text)
  const editing = mine ? where(rows, mine) : -1
  // The line the box shows under, or last did: its fold is drawn there
  // closed a moment before it opens, so that the box grows out of its line,
  // and stays there as it closes, so that the box folds back into it.
  const [boxAt, setBoxAt] = useState(editing)
  useLayoutEffect(() => {
    if (editing >= 0) setBoxAt(editing)
  }, [editing])
  const again = () => c.loadPatch(src.where, file, since)
  if (!read.value && !read.error && !mine) {
    return (
      <p class="ch-reading" role="status">
        <span class="spin" aria-hidden="true" />
        Reading its patch…
      </p>
    )
  }
  if (text === undefined) {
    return (
      <div class="ch-patch">
        {read.error && !read.value ? (
          fleeting(read.error) ? (
            <Note
              class="is-unread"
              action={
                <Button size="sm" onClick={again}>
                  Read again
                </Button>
              }
            >
              Its patch was not read: {stop(explain(read.error))}
            </Note>
          ) : (
            <p class="ch-why">{sentence(read.error)}</p>
          )
        ) : (
          <p class="ch-why">
            {elsewhere
              ? 'Its base moved since the list was read: reading what changed again…'
              : read.value
                ? 'tmag on this computer does not say what this patch compares with: update it to see its lines.'
                : 'Reading its patch…'}
          </p>
        )}
        {id && mine && <Writing c={c} id={id} w={mine} />}
      </div>
    )
  }
  // Each comment under its line, with where it is in the review.
  const placed = new Map<number, [number, Comment][]>()
  const moved: Comment[] = []
  for (const [n, x] of (id ? c.commentsOf(id).value : []).entries()) {
    if (x.file !== file) continue
    const i = where(rows, x)
    if (i < 0) moved.push(x)
    else placed.set(i, [...(placed.get(i) ?? []), [n, x]])
  }
  const begins = !!writing && !writing.value && !read.error
  // One gutter, as wide as the largest number it holds.
  const widest = rows.reduce((n, l) => Math.max(n, l.new ?? l.old ?? 0), 0)
  const language = lang(file)
  const begin = (i: number) => {
    const a = anchor(rows, i)
    if (writing && a) writing.value = { ...a, file, text: '', ...(base ? { since: base.ref } : {}) }
  }
  return (
    <div class="ch-patch">
      {read.error && <Stale c={c} error={read.error} again={again} />}
      {rows.every((l) => l.kind === 'header') ? (
        <p class="ch-why">{nothing(f, base)}</p>
      ) : (
        <div class={cls('diff', !wide.value && 'diff-p')} style={{ '--numbers': `${String(widest).length}ch` }}>
          {rows.map((l, i) => {
            if (l.kind === 'header') return null
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a patch's lines are its rows
              <Fragment key={i}>
                <Row l={l} i={i} language={language} begin={begins && commentable(l) ? () => begin(i) : undefined} />
                {placed.get(i)?.map(([n, x], j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a line's comments only grow at its end
                  <div key={j} class="cnote" data-comment={n}>
                    <Icon name="comment" size="sm" />
                    <span class="cn-t">{x.text}</span>
                    <span class="cn-s">in your review</span>
                  </div>
                ))}
                {id && (i === editing || i === boxAt) && (
                  <Fold open={i === editing && i === boxAt}>
                    <Say c={c} id={id} row={i} />
                  </Fold>
                )}
              </Fragment>
            )
          })}
        </div>
      )}
      {(moved.length > 0 || (mine && editing < 0)) && (
        <div class="ch-moved">
          <p class="ch-moved-h">Said of lines that changed since</p>
          {moved.map((x, j) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: comments only grow at their end
            <div key={j} class="ch-said">
              <p class="ch-quote">{x.code.trimStart()}</p> <p class="ch-said-t">{x.text}</p>
            </div>
          ))}
          {id && mine && editing < 0 && (
            <>
              <p class="ch-quote">{mine.code.trimStart()}</p>
              <Say c={c} id={id} />
            </>
          )}
        </div>
      )}
    </div>
  )
}

// Row is a line of a patch: a hunk's head, or a line of a hunk with its
// number in the file, the work tree's or, for a line removed, the base's;
// a mark of what became of it, in words too for assistive technology,
// which reads no colour; and the line, tabs spaced, its code lightly
// coloured as its file's language is. A number that begins a comment is a
// button; on a phone, the whole line presses it.
function Row({ l, i, language, begin }: { l: Line; i: number; language: string; begin?: () => void }) {
  if (l.kind === 'hunk') {
    return (
      <div class="dl dl-h">
        <span class="dh">{l.text}</span>
      </div>
    )
  }
  const n = l.new ?? l.old
  const shown = spaced(l.text)
  const by = hang(shown)
  const number = <span class="ln">{n}</span>
  const kind = l.kind === 'added' ? 'dl-a' : l.kind === 'removed' ? 'dl-d' : l.kind === 'context' ? 'dl-c' : 'dl-m'
  return (
    <div class={cls('dl', kind)} data-row={i}>
      {begin ? (
        <button class="ln-g" type="button" aria-label={`Comment on line ${n}`} onClick={begin}>
          {number}
        </button>
      ) : (
        <span class="ln-g">{number}</span>
      )}
      <span class="mk" aria-hidden="true">
        {l.kind === 'added' ? '+' : l.kind === 'removed' ? '−' : ''}
      </span>
      {(l.kind === 'added' || l.kind === 'removed') && <span class="hidden">{l.kind}: </span>}
      <code class="dc" style={by ? { '--hang': `${by}ch` } : undefined}>
        {commentable(l)
          ? tokens(shown, language).map((r, j) =>
              r.kind ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: a line's runs are its own, in order
                <span key={j} class={`tk-${r.kind}`}>
                  {r.text}
                </span>
              ) : (
                r.text
              ),
            )
          : shown}
      </code>
    </div>
  )
}

// Writing is the comment being written where its line does not show: the
// file and line it is about, the line quoted, and the box it is written in.
export function Writing({ c, id, w }: { c: Computer; id: string; w: Comment }) {
  return (
    <div class="ch-moved">
      <p class="ch-moved-h">
        Writing on {w.file}:{w.line}
      </p>
      <p class="ch-quote">{w.code.trimStart()}</p>
      <Say c={c} id={id} />
    </div>
  )
}

// reveal scrolls what scrolls, and nothing around it, so that a box shows
// whole between what stays over it, as its scroll margins say: the phone's
// head and its file's switcher, or the head of its file that sticks over
// its patch; and the bar at the foot. Its top shows first, where it is
// taller than the room between.
function reveal(box: HTMLElement) {
  const scroller = box.closest<HTMLElement>('.lens-pane, .p-body')
  if (!scroller) return
  const view = scroller.getBoundingClientRect()
  const margin = getComputedStyle(box)
  const top = view.top + Number.parseFloat(margin.scrollMarginTop)
  const bottom = view.bottom - Number.parseFloat(margin.scrollMarginBottom)
  const at = box.getBoundingClientRect()
  if (at.bottom > bottom) scroller.scrollTop += Math.min(at.bottom - bottom, at.top - top)
  else if (at.top < top) scroller.scrollTop -= top - at.top
}

// Say is the box the comment being written is written in: Add to review
// keeps it with the others, where it lands marked, Cancel drops it, and
// either gives the keyboard back to the line it is about, where it shows,
// else to its file. It takes the keyboard as it opens, and comes into
// sight whole as it grows out of its line, again as a keyboard shrinks the
// screen while it is written; it grows with what it holds, and keeps it as
// it folds away.
function Say({ c, id, row }: { c: Computer; id: string; row?: number }) {
  const writing = c.writingOf(id)
  const comments = c.commentsOf(id)
  const form = useRef<HTMLFormElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const kept = useRef(writing.value)
  if (writing.value) kept.current = writing.value
  const w = kept.current
  const text = w?.text ?? ''
  useLayoutEffect(() => {
    const box = form.current
    const el = field.current
    const scroller = box?.closest('.lens-pane, .p-body')
    if (!box || !el || !scroller) return
    el.focus({ preventScroll: true })
    const show = () => document.activeElement === el && reveal(box)
    show()
    // Again as the screen changes, and as the fold it opens in grows, which
    // makes the room under it that a box at a patch's end comes up into.
    const sizes = new ResizeObserver(show)
    sizes.observe(scroller)
    const fold = box.closest('.fold')
    if (fold) sizes.observe(fold)
    return () => sizes.disconnect()
  }, [])
  useGrow(field, text)
  if (!w) return null
  const done = (add: boolean) => {
    const added = add && w.text.trim() ? comments.value.length : -1
    if (added >= 0) comments.value = [...comments.value, w]
    const diff = form.current?.closest('.diff')
    const list = form.current?.closest('.changes')
    writing.value = null
    requestAnimationFrame(() => {
      const line = row !== undefined && diff?.isConnected ? diff.querySelector(`[data-row="${row}"] > .ln-g`) : null
      focusOn(line ?? list?.querySelector(`[data-file="${CSS.escape(w.file)}"]`))
      if (added >= 0) flash(list?.querySelector<HTMLElement>(`[data-comment="${added}"]`))
    })
  }
  return (
    <form
      ref={form}
      class="cbox"
      onSubmit={(e) => {
        e.preventDefault()
        done(true)
      }}
    >
      <p class="cbox-h">
        <Icon name="comment" size="sm" />
        Comment on{' '}
        <span class="mono">
          {split(w.file).name}:{w.line}
        </span>
      </p>
      <textarea
        ref={field}
        class="field"
        aria-label="Comment"
        rows={2}
        placeholder="What should change here?"
        value={text}
        onInput={(e) => (writing.value = { ...w, text: e.currentTarget.value })}
        onKeyDown={(e) => {
          // With a keyboard of its own, Enter adds and Shift+Enter starts a
          // line, as in the message; a phone's Enter starts a line. Cmd or
          // Ctrl with Enter adds wherever, and is this box's alone.
          if (e.key !== 'Enter' || e.isComposing) return
          const chord = e.metaKey || e.ctrlKey
          if (!chord && (coarse.value || e.shiftKey)) return
          e.preventDefault()
          if (text.trim()) done(true)
        }}
      />
      <div class="cbox-f">
        <span class="sp" />
        <Button kind="plain" size="sm" onClick={() => done(false)}>
          Cancel
        </Button>
        <Button kind="primary" size="sm" type="submit" disabled={!text.trim()}>
          Add to review
        </Button>
      </div>
    </form>
  )
}
