import './Changes.css'
import type { RefObject } from 'preact'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { Failure } from '../../api'
import { treeOf } from '../../attention'
import type { Computer, Where } from '../../computer'
import type { Base, Changed, Session } from '../../contract'
import { explain } from '../../explain'
import { tilde } from '../../places'
import { now } from '../../store'
import { ago } from '../../view'
import { wide } from '../frame'
import { Button, IconButton } from '../kit/Button'
import { cls } from '../kit/cls'
import { Fold } from '../kit/Fold'
import { focusOn, nowhere } from '../kit/focus'
import { Icon } from '../kit/Icon'
import { Path } from '../kit/Meta'
import { type Anchor, Pop } from '../kit/Pop'
import { howOf, letter, split, tag, totals } from './files'
import { flash, fleeting, Patch, type Source, Stale, sentence, sessionOf, stop, useNear, Writing } from './Patch'

// Changes shows what a directory changed since its base, where its
// computer compares with one, else against HEAD: a session's, or a place
// agents left. Beside the list, every file's patch follows the one before
// under a head that sticks, after a table of the files; on a phone, a list
// of the files opens one at a time. The person comments on a session's
// lines: the comments go into the session's review, which the composer
// sends, as `path:LINE: comment` lines, each with the line it is about
// quoted. The person writes one comment at a time; it is kept in the tab
// until it is added or cancelled, whatever becomes of its file.

// The read count before Changes last asked for a session's changes: a
// successful read after it proves what changesOf holds is from this report.
const readSince = new WeakMap<Session, number>()

/** Whether a session's changes were read cleanly since it last reported, so that they are what its last turn left. */
export function isRead(c: Computer, s: Session): boolean {
  const since = readSince.get(s)
  if (since === undefined) return false
  const read = c.changesOf(s.id).value
  return !!read.value && !read.error && (read.began ?? 0) > since
}

/** A session's Changes lens: what its directory changed, read again at each report of the session. */
export function ChangesLens({ c, s }: { c: Computer; s: Session }) {
  const id = s.id
  useEffect(() => {
    if (!readSince.has(s)) readSince.set(s, c.begun)
    c.loadChanges(id)
  }, [c, id, s])
  return <Changes src={{ c, where: id, stamp: s }} />
}

// placeOf names a list of changes by its computer and where it is read, for
// what the page keeps of it while another lens or page shows.
const placeOf = ({ c, where }: Source) => `${c.name}\u0000${typeof where === 'string' ? where : where.dir}`

// How far each list or file patch was scrolled, for as long as the page lives.
const scrolled = new Map<string, number>()

// Which files a desktop list had folded, whether its table of files is open,
// and which base's commits were unfolded, by place, for as long as the page lives.
const foldedOf = new Map<string, ReadonlySet<string>>()
const tableOf = new Map<string, boolean>()
const commitsOf = new Map<string, string | null>()

// What a phone showed of each list of changes: the file it opened, if one,
// and how far the list itself was scrolled then.
const shownOf = new Map<string, { file: string | null; left: number }>()

// useScrolled keeps how far what scrolls a list or patch is, and puts it
// back there as it shows again. On a phone the page makes room for the bar
// at its foot only once drawn: on the next frame its end is where it was.
function useScrolled(list: RefObject<HTMLElement | null>, key: string) {
  useLayoutEffect(() => {
    const scroller = list.current?.closest<HTMLElement>('.lens-pane, .p-body')
    if (!scroller) return
    const at = scrolled.get(key) ?? 0
    const put = () => {
      scroller.scrollTop = at
    }
    put()
    const frame = requestAnimationFrame(put)
    const keep = () => scrolled.set(key, scroller.scrollTop)
    scroller.addEventListener('scroll', keep, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      scroller.removeEventListener('scroll', keep)
    }
  }, [list, key])
}

/**
 * What the work tree of a place agents left on computer c changed since its
 * base: read as it shows, again once tmag names a later time a session ran
 * there, and, after a read that failed, at each read of the places, as the
 * list reads the place.
 */
export function DirChanges({ c, dir }: { c: Computer; dir: string }) {
  const place = c.places.value.value?.recent.find((p) => p.dir === dir)
  const tree = treeOf(place ?? { dir })
  const at = place?.at ?? ''
  const serves = c.serves.value
  const listed = c.places.value.began
  const where = useMemo(() => ({ dir: tree }), [tree])
  // biome-ignore lint/correctness/useExhaustiveDependencies: each read of the places is a chance to read a failed place again
  useEffect(() => {
    if (serves) c.loadPlace(tree, at)
  }, [c, tree, at, serves, listed])
  const read = c.changesOf(where).value
  return <Changes src={{ c, where, stamp: read.began }} />
}

// Changes is a list of changes as it reads: being read, not read, or what
// it holds, with what the person said of it, scrolled to where they left it.
function Changes({ src }: { src: Source }) {
  const { c, where } = src
  const id = sessionOf(src)
  const read = c.changesOf(where).value
  const again = () => c.loadChanges(where)
  if (!read.value) {
    const e = read.error
    return (
      <div class="changes">
        {!e ? (
          <p class="ch-reading is-list" role="status">
            <span class="spin" aria-hidden="true" />
            Reading what its directory changed…
          </p>
        ) : fleeting(e) ? (
          <Empty title="Not read" action={<Button onClick={again}>Read again</Button>}>
            {sentence(e)}
          </Empty>
        ) : (
          <Empty title="No changes to show">{sentence(e)}</Empty>
        )}
      </div>
    )
  }
  const { top, files, truncated, base } = read.value
  const said = id ? c.commentsOf(id).value : []
  const writing = id ? c.writingOf(id).value : null
  const listed = (path: string) => files.some((f) => f.path === path)
  const unlisted = said.filter((x) => !listed(x.file))
  const empty =
    !base || base.ref === 'HEAD'
      ? base || !id
        ? 'Nothing uncommitted'
        : 'Nothing changed against HEAD'
      : `Nothing changed since ${base.ref}`
  const props = { src, files, base, truncated: !!truncated, writing, unlisted, empty }
  return (
    <div class={cls('changes', !wide.value && 'pch')}>
      {read.error && <Stale c={c} error={read.error} again={again} />}
      <p class="ch-top mono" title={top}>
        <bdi>{tilde(top, c.places.value.value?.home)}</bdi>
      </p>
      {wide.value ? <Desk {...props} /> : <Phone {...props} />}
      {truncated && <p class="ch-why">tmag lists no more of them.</p>}
    </div>
  )
}

interface Shown {
  src: Source
  files: Changed[]
  base: Base | undefined
  truncated: boolean
  writing: ReturnType<Computer['writingOf']>['value']
  unlisted: ReturnType<Computer['commentsOf']>['value']
  /** What shows where no file changed. */
  empty: string
}

// Desk is a list of changes beside the list of sessions: its head, the
// table of its files, which takes the person to each, marking the file it
// lands on, and every file's patch under a head that folds it.
function Desk({ src, files, base, truncated, writing, unlisted, empty }: Shown) {
  const { c } = src
  const id = sessionOf(src)
  const place = placeOf(src)
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => foldedOf.get(place) ?? new Set())
  const [table, setTable] = useState(() => tableOf.get(place) ?? true)
  const root = useRef<HTMLDivElement>(null)
  useScrolled(root, place)
  const updateFolded = (next: ReadonlySet<string>) => {
    foldedOf.set(place, next)
    setFolded(next)
  }
  const toggleTable = () => {
    const next = !table
    tableOf.set(place, next)
    setTable(next)
  }
  const apart = writing && (folded.has(writing.file) || !files.some((f) => f.path === writing.file))
  // to brings a file's head to the top of what scrolls, its patch unfolded,
  // and the keyboard to it.
  const to = (path: string) => {
    if (folded.has(path)) updateFolded(without(folded, path))
    requestAnimationFrame(() => {
      const head = root.current?.querySelector<HTMLElement>(`.dfile-h[data-file="${CSS.escape(path)}"]`)
      const scroller = head?.closest<HTMLElement>('.lens-pane, .p-body')
      if (!head || !scroller) return
      const section = head.parentElement ?? head
      scroller.scrollTop += section.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      focusOn(head)
      flash(head)
    })
  }
  return (
    <div ref={root} class="ch-desk">
      <Head src={src} files={files} base={base} truncated={truncated} />
      {apart && id && <Writing c={c} id={id} w={writing} />}
      <Unlisted said={unlisted} />
      {files.length > 1 && (
        <nav class="toc" aria-label="Files">
          <button class="toc-h" type="button" aria-expanded={table} onClick={toggleTable}>
            <Icon name="chev-r" size="sm" />
            Files
          </button>
          <Fold open={table}>
            {files.map((f) => (
              <button key={`${f.status}/${f.path}`} class="toc-row" type="button" onClick={() => to(f.path)}>
                <FileName f={f} base={base} />
                <span class="sp" />
                <Stat f={f} />
              </button>
            ))}
          </Fold>
        </nav>
      )}
      {files.map((f) => (
        <DeskFile
          key={`${f.status}/${f.path}`}
          src={src}
          f={f}
          base={base}
          folded={folded.has(f.path)}
          fold={() => updateFolded(folded.has(f.path) ? without(folded, f.path) : new Set(folded).add(f.path))}
        />
      ))}
      {!files.length && <Empty title={empty} icon="check" />}
    </div>
  )
}

const without = (set: ReadonlySet<string>, one: string) => new Set([...set].filter((x) => x !== one))

// DeskFile is a file beside the list: its head, which sticks over its patch
// while the patch scrolls by and folds it, and its patch, read as it comes
// near.
function DeskFile({
  src,
  f,
  base,
  folded,
  fold,
}: {
  src: Source
  f: Changed
  base: Base | undefined
  folded: boolean
  fold: () => void
}) {
  const section = useRef<HTMLElement>(null)
  const head = useRef<HTMLButtonElement>(null)
  const near = useNear(section)
  // Folded, its head stays where it was as its patch folds away under it,
  // and the files after it come up beneath: a head that sticks over a patch
  // scrolled into would otherwise go up with the patch's end, and leave the
  // person in a later file.
  useLayoutEffect(() => {
    const el = section.current
    const h = head.current
    const scroller = el?.closest<HTMLElement>('.lens-pane, .p-body')
    if (!folded || !el || !h || !scroller) return
    const was = h.getBoundingClientRect().top
    const keep = new ResizeObserver(() => {
      scroller.scrollTop += h.getBoundingClientRect().top - was
      // Until its patch is gone.
      if (!el.querySelector(':scope > .fold')) keep.disconnect()
    })
    keep.observe(el)
    return () => keep.disconnect()
  }, [folded])
  return (
    <section ref={section} class="dfile">
      <button ref={head} class="dfile-h" type="button" data-file={f.path} aria-expanded={!folded} onClick={fold}>
        <Icon name="chev-r" size="sm" />
        <FileName f={f} base={base} />
        <span class="sp" />
        <Stat f={f} />
      </button>
      <Fold open={!folded}>
        <Patch src={src} f={f} base={base} near={near} />
      </Fold>
    </section>
  )
}

// Phone is a list of changes on a phone: its head, its commits, and its
// files, each of which opens on a page of its own, with the way back to the
// list and on to the files beside it, which sticks over its patch. What
// showed last shows again; at first, the file of the comment being written.
function Phone({ src, files, base, truncated, writing, unlisted, empty }: Shown) {
  const { c } = src
  const id = sessionOf(src)
  const place = placeOf(src)
  const last = shownOf.get(place)
  const [open, setOpen] = useState<string | null>(last ? last.file : (writing?.file ?? null))
  const root = useRef<HTMLDivElement>(null)
  // Where the list was scrolled to, for the way back to it.
  const left = useRef(last?.left ?? scrolled.get(place) ?? 0)
  const at = open === null ? -1 : files.findIndex((f) => f.path === open)
  const f = files[at]
  // Clear a remembered selection once its file is gone so a later reappear
  // does not silently open it over the list.
  useEffect(() => {
    if (open === null || f) return
    shownOf.set(place, { file: null, left: left.current })
    setOpen(null)
  }, [place, open, f])
  const scrollKey = f ? `${place}\u0000${f.path}` : place
  useScrolled(root, scrollKey)
  // The file the person moved from, once they moved: the list's is none.
  const from = useRef<string | null | undefined>(undefined)
  const go = (path: string | null) => {
    const scroller = root.current?.closest<HTMLElement>('.lens-pane, .p-body')
    if (scroller && !f) {
      left.current = scroller.scrollTop
      scrolled.set(place, left.current)
    }
    if (path !== null) scrolled.set(`${place}\u0000${path}`, 0)
    else scrolled.set(place, left.current)
    from.current = f?.path ?? null
    shownOf.set(place, { file: path, left: left.current })
    setOpen(path)
  }
  // The keyboard goes to the way back from a file opened from the list, back
  // to the row of the file left for the list, and stays on the way on to the next.
  useLayoutEffect(() => {
    const was = from.current
    if (was === undefined) return
    from.current = undefined
    if (!f) focusOn(root.current?.querySelector(`.frow[data-file="${CSS.escape(was ?? '')}"]`))
    else if (was === null || nowhere()) focusOn(root.current?.querySelector('.fs-back'))
  })
  if (!f) {
    return (
      <div ref={root} class="ch-phone">
        <Head src={src} files={files} base={base} truncated={truncated} />
        {writing && id && <Writing c={c} id={id} w={writing} />}
        <Unlisted said={unlisted} />
        {files.length ? (
          <div class="pch-files">
            {files.map((g) => (
              <button
                key={`${g.status}/${g.path}`}
                class="frow"
                type="button"
                data-file={g.path}
                onClick={() => go(g.path)}
              >
                <FileName f={g} base={base} stacked />
                <Stat f={g} />
                <Icon name="chev-r" size="sm" class="i-dim" />
              </button>
            ))}
          </div>
        ) : (
          <Empty title={empty} icon="check" />
        )}
      </div>
    )
  }
  const n = files.length
  return (
    <div ref={root} class="ch-phone">
      <div class="fswitch">
        <Button kind="plain" size="sm" icon="chev-l" class="fs-back" onClick={() => go(null)}>
          {n} file{n === 1 ? '' : 's'}
        </Button>
        <span class="fs-name">
          <span class="mono">{split(f.path).name}</span>
          <span class="num fs-pos">
            {at + 1}/{n}
          </span>
        </span>
        <IconButton
          icon="chev-l"
          label="Previous file"
          disabled={at === 0}
          onClick={() => go(files[at - 1]?.path ?? null)}
        />
        <IconButton
          icon="chev-r"
          label="Next file"
          disabled={at === n - 1}
          onClick={() => go(files[at + 1]?.path ?? null)}
        />
      </div>
      <p class="pdiff-path">
        <FileName f={f} base={base} whole />
        <span class="sp" />
        <Stat f={f} />
      </p>
      <Patch key={f.path} src={src} f={f} base={base} near />
    </div>
  )
}

// Head says what the files are compared with, which the person changes,
// how many there are with the lines they added and removed, the commits
// HEAD made since the base, which unfold, and the comments the person wrote
// of a session's lines, which they discard from here.
function Head({
  src,
  files,
  base,
  truncated,
}: {
  src: Source
  files: Changed[]
  base: Base | undefined
  truncated: boolean
}) {
  const { c } = src
  const id = sessionOf(src)
  const place = placeOf(src)
  const desk = wide.value
  // The commits show unfolded for the base they were unfolded for.
  const [unfolded, setUnfolded] = useState<string | null>(() => commitsOf.get(place) ?? null)
  const made = base ? base.commits.length + (base.earlier_commits ?? 0) : 0
  const shown = !!base && unfolded === base.ref
  const toggleCommits = () => {
    const next = shown ? null : (base?.ref ?? null)
    commitsOf.set(place, next)
    setUnfolded(next)
  }
  const all = totals(files)
  const n = files.length
  const ask = c.askedOf(src.where).value
  const button = made > 0 && (
    <Button
      kind="plain"
      size="sm"
      icon="commit"
      class={cls('ch-made', !desk && 'pch-commits')}
      aria-expanded={shown}
      onClick={toggleCommits}
    >
      {made} commit{made === 1 ? '' : 's'}
      <Icon name="chev-d" size="sm" class="i-dim" />
    </Button>
  )
  // What they unfold; on a phone one part of the page with them, which
  // keeps its parts apart by a gap: their own space comes and goes with it.
  const list = (
    <Fold open={shown}>
      {base && (
        <ol class="commits">
          {base.commits.map((k) => (
            <li key={k.id}>
              <span class="mono sha">{k.id.slice(0, 7)}</span>
              <span class="c-msg">{k.subject || k.id.slice(0, 12)}</span>
              <span class="c-at num">{ago(k.at, now.value)}</span>
            </li>
          ))}
          {!!base.earlier_commits && <li class="c-earlier">and {base.earlier_commits} before them</li>}
        </ol>
      )}
    </Fold>
  )
  return (
    <>
      <div class="ch-head">
        {base ? <BaseToken c={c} where={src.where} base={base} /> : <span class="ch-against">Uncommitted</span>}
        {n > 0 && (
          <span class="ch-stats num">
            <span>
              {n}
              {truncated ? '+' : ''} file{n === 1 && !truncated ? '' : 's'}
            </span>
            <Lines added={all.added} removed={all.removed} />
          </span>
        )}
        <span class="sp" />
        {desk && button}
        {id && <Review c={c} id={id} />}
      </div>
      {ask && !ask.error && (
        <p class="ch-why" role="status">
          Comparing with {ask.ref}…
        </p>
      )}
      {desk
        ? list
        : button && (
            <div>
              {button}
              {list}
            </div>
          )}
    </>
  )
}

// BaseToken names the base the files are compared with, and opens
// the form that asks for another: a ref the person names, or HEAD for what
// is not committed. The form stays while the list is read with it, and
// closes once the list shows it, the keyboard back on the token; one tmag
// refused says why in the form, opened again if it was closed, with the ref
// selected to be named again, until the person compares again; the base
// before stays.
function BaseToken({ c, where, base }: { c: Computer; where: Where; base: Base }) {
  const ask = c.askedOf(where).value
  const pop = useRef<Anchor | null>(null)
  // Whether the person asked from the form, and the refusal it last opened for.
  const asking = useRef(false)
  const opened = useRef<Error | null>(null)
  useLayoutEffect(() => {
    const a = pop.current
    if (!a) return
    if (ask?.error && opened.current !== ask.error) {
      opened.current = ask.error
      if (!a.open) a.toggle()
    } else if (asking.current && !ask) {
      asking.current = false
      if (a.open) a.toggle()
      focusOn((a.ref as { current: HTMLElement | null }).current)
    }
  })
  const compare = (ref: string) => {
    asking.current = true
    c.compare(where, ref)
  }
  return (
    <Pop
      menu={false}
      label="Compare with"
      class="ch-base-pop"
      anchor={(a) => {
        pop.current = a
        return (
          <button
            ref={a.ref}
            type="button"
            class="tok ch-base"
            title="Compare with another base"
            aria-expanded={a['aria-expanded']}
            aria-haspopup={a['aria-haspopup']}
            popovertarget={a.popovertarget}
          >
            {base.ref === 'HEAD' ? (
              'Uncommitted'
            ) : (
              <span>
                since <b>{base.ref}</b>
              </span>
            )}
            <Icon name="chev-d" size="sm" />
          </button>
        )
      }}
    >
      <BaseForm c={c} where={where} base={base} compare={compare} />
    </Pop>
  )
}

// reason is why tmag refused something, past the words its code says
// again, as "no base: " says no_base.
function reason(e: Error): string {
  const why = explain(e)
  const words = e instanceof Failure ? `${e.code.replaceAll('_', ' ')}: ` : ''
  return words && why.startsWith(words) ? why.slice(words.length) : why
}

// BaseForm asks for the ref to compare with, the base's as it opens, or the
// one tmag refused, with why, selected, with the keyboard.
function BaseForm({
  c,
  where,
  base,
  compare,
}: {
  c: Computer
  where: Where
  base: Base
  compare: (ref: string) => void
}) {
  const ask = c.askedOf(where).value
  const [ref, setRef] = useState(ask?.error ? ask.ref : base.ref)
  const field = useRef<HTMLInputElement>(null)
  // The field takes the keyboard as the form opens, and again, all of it
  // selected, at a refusal.
  const refused = ask?.error
  // biome-ignore lint/correctness/useExhaustiveDependencies: each refusal selects the ref again
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true })
    field.current?.select()
  }, [refused])
  const busy = !!ask && !ask.error
  return (
    <form
      class="ch-base-form"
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
      {refused && (
        <p class="ch-err" role="alert">
          Not compared with {ask.ref}: {stop(reason(refused))}
        </p>
      )}
      <div class="ch-base-acts">
        <Button kind="plain" size="sm" disabled={busy} onClick={() => compare('HEAD')}>
          Uncommitted only
        </Button>
        <span class="sp" />
        <Button kind="primary" size="sm" type="submit" disabled={!ref.trim()} busy={busy}>
          Compare
        </Button>
      </div>
    </form>
  )
}

// Review says how many comments wait to go with the session's next message,
// as chips over its composer, and discards them once the person confirms
// it, the keyboard on Keep, and back on Discard… once kept.
function Review({ c, id }: { c: Computer; id: string }) {
  const comments = c.commentsOf(id)
  const [asking, setAsking] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  const before = useRef(asking)
  useLayoutEffect(() => {
    if (asking !== before.current) focusOn(box.current?.querySelector(asking ? '.ch-keep' : '.ch-discard'))
    before.current = asking
  }, [asking])
  const n = comments.value.length
  if (!n) return null
  return (
    <span ref={box} class={cls('ch-review', asking && 'is-asking')}>
      {asking ? (
        <>
          <span class="ch-review-t">{n === 1 ? 'The comment goes for good.' : `The ${n} comments go for good.`}</span>
          <Button size="sm" class="ch-keep" onClick={() => setAsking(false)}>
            Keep
          </Button>
          <Button kind="danger" size="sm" onClick={() => (comments.value = [])}>
            Discard
          </Button>
        </>
      ) : (
        <>
          <Icon name="comment" size="sm" />
          <span class="ch-review-t">
            {n} comment{n === 1 ? '' : 's'} in review
          </span>
          <Button kind="plain" size="sm" class="ch-discard" onClick={() => setAsking(true)}>
            Discard…
          </Button>
        </>
      )}
    </span>
  )
}

// Unlisted holds what was said of files the list no longer has: what each
// was said of, quoted.
function Unlisted({ said }: { said: ReturnType<Computer['commentsOf']>['value'] }) {
  if (!said.length) return null
  return (
    <div class="ch-moved">
      <p class="ch-moved-h">Said of files it no longer lists</p>
      {said.map((x, j) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: comments only grow at their end
        <div key={j} class="ch-said">
          <p class="ch-quote">
            {x.file}:{x.line} {x.code.trimStart()}
          </p>{' '}
          <p class="ch-said-t">{x.text}</p>
        </div>
      ))}
    </div>
  )
}

// FileName is a file as a row names it: how it changed, in a letter of its
// colour and in words for assistive technology; its path, the directory
// quiet and the name in full ink, the directory over the name on a phone's
// row, or the path whole; and what HEAD has not committed of it.
function FileName({
  f,
  base,
  stacked,
  whole,
}: {
  f: Changed
  base: Base | undefined
  stacked?: boolean
  whole?: boolean
}) {
  const by = letter(f, base)
  const how = howOf(by)
  const t = tag(f, base)
  const { dir, name } = split(f.path)
  return (
    <>
      <span class={cls('ch-l', `is-${how.kind}`)} aria-hidden="true">
        {by}
      </span>
      <span class="hidden">{how.word} </span>
      {whole ? (
        <span class="ch-path">
          <span class="ch-name">{f.path}</span>
        </span>
      ) : stacked ? (
        <span class="ch-path is-stacked">
          {dir && <Path class="ch-dir">{dir}</Path>}
          <Path class="ch-name">{name}</Path>
        </span>
      ) : (
        <Path class="ch-path">
          {dir && <span class="ch-dir">{dir}</span>}
          <span class="ch-name">{name}</span>
        </Path>
      )}
      {t && <span class="pill ch-tag">{t}</span>}
    </>
  )
}

// Stat says how a file changed: its lines added and removed, or why tmag
// counted none.
function Stat({ f }: { f: Changed }) {
  if (f.filtered) return <span class="ch-stat">filtered</span>
  if (f.binary) return <span class="ch-stat">binary</span>
  if (f.added === undefined) return null
  return (
    <span class="ch-stat num">
      <Lines added={f.added} removed={f.removed ?? 0} />
    </span>
  )
}

// Lines are lines added and removed, a count of none left out.
function Lines({ added, removed }: { added: number; removed: number }) {
  return (
    <>
      {added > 0 && <span class="add">+{added}</span>}
      {removed > 0 && <span class="del">−{removed}</span>}
    </>
  )
}

// Empty is what shows in place of a list: what it says, and what may be
// done.
function Empty({
  title,
  icon,
  action,
  children,
}: {
  title: string
  icon?: 'check'
  action?: preact.ComponentChildren
  children?: preact.ComponentChildren
}) {
  return (
    <div class="ch-empty">
      {icon && <Icon name={icon} />}
      <p class="ch-empty-t">{title}</p>
      {children && <p class="ch-empty-s">{children}</p>}
      {action}
    </div>
  )
}
