import { useEffect, useState } from 'preact/hooks'
import type { Computer } from '../computer'
import type { Base, Changed, Session } from '../contract'
import { anchor, type Comment, commentable, lines, prompt, trusted, where } from '../patch'
import { now } from '../store'
import { ago } from '../view'
import { cls, explain } from './explain'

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
  const [open, setOpen] = useState<string | null>(writing?.file ?? null)
  if (!read.value) {
    return (
      <p class={cls('empty', read.error && 'error')}>
        {read.error ? explain(read.error) : 'Reading what its directory changed…'}
      </p>
    )
  }
  const { top, files, truncated, base } = read.value
  const said = comments.value
  // A comment being written shows on its line where its file's patch is
  // open, and here otherwise; and so do those said of files no longer listed.
  const apart = writing && (open !== writing.file || !files.some((f) => f.path === writing.file))
  const unlisted = said.filter((x) => !files.some((f) => f.path === x.file))
  return (
    <div class="changes">
      {read.error && <Stale error={read.error} again={() => c.loadChanges(id)} />}
      {base && <Since key={base.ref} c={c} id={id} base={base} />}
      <p class="muted top">{top}</p>
      {apart && <Writing c={c} id={id} w={writing} />}
      {unlisted.length > 0 && (
        <div class="moved">
          <p class="muted">Said of files it no longer lists:</p>
          {unlisted.map((x, j) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: comments only grow at their end
            <p key={j} class="comment">
              <code>
                {x.file}:{x.line} {x.code}
              </code>{' '}
              {x.text}
            </p>
          ))}
        </div>
      )}
      {!files.length && (
        <p class="empty">
          {!base || base.ref === 'HEAD' ? 'Nothing changed against HEAD.' : `Nothing changed since ${base.ref}.`}
        </p>
      )}
      <ul class="files">
        {files.map((f) => {
          const t = tag(f, base)
          return (
            <li key={`${f.status}/${f.path}`}>
              <button
                class="file"
                type="button"
                aria-expanded={open === f.path}
                onClick={() => setOpen(open === f.path ? null : f.path)}
              >
                <span class={cls('status', kind(f, base))}>{letter(f, base)}</span>
                <span class="path">{f.path}</span>
                {t && <span class="tag">{t}</span>}
                <span class="count">{count(f)}</span>
              </button>
              {open === f.path && <Patch c={c} id={id} s={s} file={f.path} base={base} />}
            </li>
          )
        })}
      </ul>
      {truncated && <p class="muted">tmag lists no more of them.</p>}
      {said.length > 0 && (
        <div class="put">
          <span class="count">
            {said.length} comment{said.length === 1 ? '' : 's'}
          </span>
          <button class="link" type="button" onClick={() => (comments.value = [])}>
            Discard
          </button>
          <button
            class="primary"
            type="button"
            onClick={() => {
              const draft = c.draftOf(id)
              const rowsOf = (file: string) =>
                lines(trusted(c.patchOf(id, file, base?.commit).value.value, base?.commit) ?? '')
              const note = prompt(said, rowsOf, base?.ref)
              draft.value = draft.value ? `${draft.value}\n\n${note}` : note
              comments.value = []
              put()
            }}
          >
            Put in the message
          </button>
        </div>
      )}
    </div>
  )
}

// letter is how git says a file changed: since the base, where there is one,
// = when nothing of it is left; else its two status letters against HEAD.
const letter = (f: Changed, base: Base | undefined) => (base ? f.since || '=' : f.status)

// kind is how a file changed, as its letter says: added, deleted, the same
// as the base, not known to git, or otherwise modified.
function kind(f: Changed, base: Base | undefined): string {
  if (base) return f.since === 'A' ? 'added' : f.since === 'D' ? 'deleted' : f.since ? 'modified' : 'same'
  if (f.status.includes('?')) return 'untracked'
  if (f.status.includes('A')) return 'added'
  if (f.status.includes('D')) return 'deleted'
  return 'modified'
}

// tag says, of a file compared with a base, what HEAD has not committed of
// it: a file git does not know, and, once HEAD made commits since the base,
// any other with changes of its own.
function tag(f: Changed, base: Base | undefined): string {
  if (!base) return ''
  if (f.status === '??') return 'untracked'
  return base.commits.length && f.status.trim() ? 'uncommitted' : ''
}

// Since names the base the files are compared with and the commits HEAD made
// since it, which the person opens; and asks for another base: a ref they
// name, or HEAD for what is not committed. Until the list shows it, it says
// so; one tmag refused it says why, with the ref to change, and the base
// before stays.
function Since({ c, id, base }: { c: Computer; id: string; base: Base }) {
  const asked = c.askedOf(id)
  const ask = asked.value
  const [shown, setShown] = useState(false)
  const [changing, setChanging] = useState(false)
  const [ref, setRef] = useState(base.ref)
  const open = changing || !!ask?.error
  const made = base.commits.length + (base.earlier_commits ?? 0)
  const compare = (to: string) => {
    c.compare(id, to)
    setChanging(false)
  }
  return (
    <div class="since">
      <p class="since-head">
        <span class="against">
          {base.ref === 'HEAD' ? (
            'Uncommitted'
          ) : (
            <>
              Since <span class="ref">{base.ref}</span>
            </>
          )}
        </span>
        {made > 0 && (
          <button class="link" type="button" aria-expanded={shown} onClick={() => setShown(!shown)}>
            {made} commit{made === 1 ? '' : 's'}
          </button>
        )}
        <button
          class="link"
          type="button"
          aria-expanded={open}
          onClick={() => {
            if (ask?.error) asked.value = null
            setRef(base.ref)
            setChanging(!open)
          }}
        >
          Compare with…
        </button>
      </p>
      {shown && (
        <ol class="commits">
          {base.commits.map((k) => (
            <li key={k.id} class="commit">
              <span class="subject">{k.subject || k.id.slice(0, 12)}</span>
              <span class="sha">{k.id.slice(0, 7)}</span>
              <span class="when">{ago(k.at, now.value)}</span>
            </li>
          ))}
          {!!base.earlier_commits && <li class="commit muted">and {base.earlier_commits} before them</li>}
        </ol>
      )}
      {ask && !ask.error && (
        <p class="muted" role="status">
          Comparing with {ask.ref}…
        </p>
      )}
      {open && (
        <form
          class="base"
          onSubmit={(e) => {
            e.preventDefault()
            if (ref.trim()) compare(ref.trim())
          }}
        >
          <input
            aria-label="Base"
            placeholder="A branch, tag or commit"
            autocapitalize="none"
            autocomplete="off"
            spellcheck={false}
            value={ref}
            onInput={(e) => setRef(e.currentTarget.value)}
          />
          <button class="primary" type="submit" disabled={!ref.trim()}>
            Compare
          </button>
          <button type="button" onClick={() => compare('HEAD')}>
            Uncommitted only
          </button>
        </form>
      )}
      {ask?.error && (
        <p class="error" role="alert">
          Not compared with {ask.ref}: {explain(ask.error)}
        </p>
      )}
    </div>
  )
}

// count says how a file changed: its lines added and removed, or why tmag
// counted none.
function count(f: Changed): string {
  if (f.filtered) return 'filtered'
  if (f.binary) return 'binary'
  return f.added === undefined ? '' : `+${f.added} −${f.removed ?? 0}`
}

// Stale says that what shows could not be read again, and reads it again.
function Stale({ error, again }: { error: Error; again: () => void }) {
  return (
    <p class="stale" role="status">
      Not read again: {explain(error)} It shows what was read before.{' '}
      <button class="link" type="button" onClick={again}>
        Read again
      </button>
    </p>
  )
}

// Patch is one file's patch, since the commit the list compared with, read
// when it opens and again whenever the watch reports the session, with the
// comments said of its lines, each of which keeps the base it was said on. A
// comment stays
// with the line it is about as the patch changes under it; one whose line
// cannot be told apart in it any more shows at the patch's end, with the
// line quoted. While a comment is being written, and while the patch could
// not be read again, no other is begun.
function Patch({
  c,
  id,
  s,
  file,
  base,
}: {
  c: Computer
  id: string
  s: Session | undefined
  file: string
  base: Base | undefined
}) {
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
  if (text === undefined) {
    return (
      <>
        <p class={cls('muted', read.error && 'error')}>
          {elsewhere
            ? 'Its base moved since the list was read: reading what changed again…'
            : read.value
              ? 'tmag on this computer does not say what this patch compares with: update it to see its lines.'
              : read.error
                ? explain(read.error)
                : 'Reading its patch…'}
        </p>
        {mine && <Writing c={c} id={id} w={mine} />}
      </>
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
  return (
    <div class="patch">
      {read.error && <Stale error={read.error} again={() => c.loadPatch(id, file, since)} />}
      {rows.map((l, i) => {
        const a = begins ? anchor(rows, i) : undefined
        const numbered = commentable(l)
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a patch's lines are its rows
          <div key={i}>
            {a ? (
              <button
                class={cls('line', l.kind)}
                type="button"
                onClick={() => (writing.value = { ...a, file, text: '', ...(base ? { since: base.ref } : {}) })}
              >
                <span class="no">{l.old ?? ''}</span>
                <span class="no">{l.new ?? ''}</span>
                <span class="code">{l.text}</span>
              </button>
            ) : (
              <div class={cls('line', l.kind)}>
                {numbered && (
                  <>
                    <span class="no">{l.old ?? ''}</span>
                    <span class="no">{l.new ?? ''}</span>
                  </>
                )}
                <span class="code">{l.text}</span>
              </div>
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
          <p class="muted">Said of lines that changed since:</p>
          {moved.map((x, j) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: comments only grow at their end
            <p key={j} class="comment">
              <code>{x.code}</code> {x.text}
            </p>
          ))}
          {mine && editing < 0 && (
            <>
              <p class="comment">
                <code>{mine.code}</code>
              </p>
              <Say c={c} id={id} />
            </>
          )}
        </div>
      )}
    </div>
  )
}

// Writing is the comment being written where its line does not show: the
// file and line it is about, the line quoted, and the box it is written in.
function Writing({ c, id, w }: { c: Computer; id: string; w: Comment }) {
  return (
    <div class="moved">
      <p class="muted">
        Writing on {w.file}:{w.line}
      </p>
      <p class="comment">
        <code>{w.code}</code>
      </p>
      <Say c={c} id={id} />
    </div>
  )
}

// Say is the box the comment being written is written in: Add keeps it with
// the others, Cancel drops it.
function Say({ c, id }: { c: Computer; id: string }) {
  const writing = c.writingOf(id)
  const comments = c.commentsOf(id)
  const w = writing.value
  if (!w) return null
  const done = (add: boolean) => {
    if (add && w.text.trim()) comments.value = [...comments.value, w]
    writing.value = null
  }
  return (
    <form
      class="say"
      onSubmit={(e) => {
        e.preventDefault()
        done(true)
      }}
    >
      <textarea
        aria-label="Comment"
        rows={2}
        placeholder="What to say of this line"
        value={w.text}
        onInput={(e) => (writing.value = { ...w, text: e.currentTarget.value })}
      />
      <button type="button" onClick={() => done(false)}>
        Cancel
      </button>
      <button class="primary" type="submit">
        Add
      </button>
    </form>
  )
}
