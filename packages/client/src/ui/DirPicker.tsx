import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Failure } from '../api'
import type { Computer } from '../computer'
import { explain } from '../explain'
import { aparts, expand, tilde, where } from '../places'
import { chosen, missing } from '../start'
import { Folder, Up } from './icons'
import { Button, IconButton } from './kit/Button'
import { Notice } from './kit/Notice'
import { Placed } from './kit/Placed'
import { Place, Tag } from './kit/Tag'

// A path as the person types it, read into the directory whose
// subdirectories it completes and the start of the name it completes.
function completing(path: string): { parent: string; prefix: string } | null {
  if (!path.startsWith('/')) return null
  const cut = path.lastIndexOf('/')
  return { parent: path.slice(0, cut) || '/', prefix: path.slice(cut + 1) }
}

const join = (dir: string, name: string) => `${dir === '/' ? '' : dir}/${name}`

// above is the directory that holds another, written to be completed.
const above = (dir: string) => `${dir.slice(0, dir.lastIndexOf('/'))}/`

/** How many of the directories a path completes in the picker shows. */
const shownAtOnce = 60

/** How many places agents ran in the picker offers. */
const placesShown = 8

// DirPicker is where the person chooses the directory an agent starts in:
// the directory chosen, as a row that opens the picker; in it, a path that
// completes from the directories in it as it is typed, and the places
// sessions ran in lately, where the computer lists them; else the
// directories its sessions and panes run in now. A place picked from a
// list goes to onChoose too. The row, or the path while the picker is
// open, has the id given, for the sheet to bring the person back to it.
export function DirPicker({
  id,
  c,
  value,
  onChange,
  onChoose,
  open,
  setOpen,
}: {
  id: string
  c: Computer
  value: string
  /** What the person typed or browsed to, and whether the picker stays open. */
  onChange: (typed: string, open?: boolean) => void
  onChoose: (dir: string) => void
  open: boolean
  setOpen: (open: boolean) => void
}) {
  const lists = c.can('dirs')
  // Until the person types, the picker offers the places; once they type,
  // the directories their path completes in.
  const [typing, setTyping] = useState(false)
  const places = c.places.value.value
  const home = places?.home
  const path = chosen(value, home)
  // Where the computer lists directories, the places are read as the
  // picker opens; the directory the path completes in, as it is typed.
  useEffect(() => {
    if (lists && !places) c.loadPlaces()
  }, [c, lists, places])
  const typed = typing || value.endsWith('/') ? completing(expand(value, home)) : null
  const parent = typed?.parent
  useEffect(() => {
    if (lists && open && parent) c.loadDir(parent)
  }, [c, lists, open, parent])
  // The directory chosen is read too, for the repository it is in.
  useEffect(() => {
    if (!lists || !path.startsWith('/')) return
    const read = setTimeout(() => c.loadDir(path), 300)
    return () => clearTimeout(read)
  }, [c, lists, path])

  // Focus follows the person's own moves between the row and the picker:
  // one who opened it from the keyboard types next; one who closed it from
  // in it is back on the row, where the focus would otherwise be lost.
  const row = useRef<HTMLButtonElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const moved = useRef<'in' | 'out' | null>(null)
  // Where the computer lists directories, a path is used once it said the
  // path is one; elsewhere, as typed, for tmag start to say.
  const checked = lists && path.startsWith('/') ? c.dirOf(path).value : undefined
  const usable = path.startsWith('/') && (!lists || (!!checked?.value && !missing(c, path)))
  // Enter on a path the computer has yet to say is a directory uses it once
  // it says so.
  const [meant, setMeant] = useState<string | null>(null)
  const close = () => {
    setMeant(null)
    moved.current = 'out'
    setOpen(false)
  }
  useEffect(() => {
    if (open && meant === path && usable) close()
  })
  // biome-ignore lint/correctness/useExhaustiveDependencies: the focus moves once the picker opened or closed
  useLayoutEffect(() => {
    const to = moved.current
    moved.current = null
    const el = field.current
    if (el && to === 'in') {
      el.focus({ preventScroll: true })
      el.setSelectionRange(el.value.length, el.value.length)
    } else if (to === 'out' && (!document.activeElement || document.activeElement === document.body))
      row.current?.focus({ preventScroll: true })
    // The path shows its end, where the directory's name is.
    if (el) el.scrollLeft = el.scrollWidth
  }, [open])

  const repo = path.startsWith('/') ? c.repoAt(path) : undefined
  const w = path.startsWith('/') ? where(path, repo) : undefined
  if (!open) {
    return (
      <button
        ref={row}
        class="where-row plane-row"
        type="button"
        id={id}
        aria-label={`Directory ${path}, change it`}
        onClick={(e) => {
          if (e.detail === 0) moved.current = 'in'
          setOpen(true)
        }}
      >
        <Folder />
        <span class="where-text">
          <span class="where-line">
            <span class="where-name">{w?.name || 'Choose a directory'}</span>
            <Place w={w} />
          </span>
          {path && (
            <span class="where-path">
              <bdi>{tilde(path, home)}</bdi>
            </span>
          )}
        </span>
        <span class="where-change">Change</span>
      </button>
    )
  }

  const known = lists
    ? (places?.recent ?? []).map((p) => p.dir)
    : [
        ...c.view.value.panes.flatMap((p) => (p.cwd ? [p.cwd] : [])),
        ...[...c.view.value.sessions.values()].flatMap((s) => (s.cwd ? [s.cwd] : [])),
      ]
  const start = typing ? expand(value, home) : ''
  const recent = [...new Set(known)].filter((d) => !start || d.startsWith(start)).slice(0, placesShown)
  const listing = parent ? c.dirOf(parent).value : undefined
  const hidden = typed?.prefix.startsWith('.')
  const subdirs = (listing?.value?.dirs ?? []).filter(
    (d) => d.name.toLowerCase().startsWith((typed?.prefix ?? '').toLowerCase()) && (hidden || !d.name.startsWith('.')),
  )
  // A path that names no directory may still be the start of one listed.
  // One that is not names none, as soon as the directory it completes in,
  // listed whole, has nothing that starts so: that is said once, of the path.
  const nothing = !!typed?.prefix && !!listing?.value && !listing.value.truncated && !subdirs.length
  const none = lists && (nothing || (missing(c, path) && !subdirs.length))
  // Up goes above the directories listed, or above the directory chosen.
  const from = parent ?? (path.startsWith('/') ? path : '')
  const up = lists && from && from !== '/' ? above(from) : undefined
  // Why tmag could not list a directory, unless there is none: the path's
  // own note says that once.
  const unread = listing?.error && !(listing.error instanceof Failure && listing.error.code === 'not_found')
  // A directory picked from a list is typed for the person; a place is
  // used at once, a directory browsed into is completed further.
  const pick = (dir: string, browse = true) => {
    onChange(tilde(dir, home), browse)
    onChoose(chosen(dir, home))
  }
  return (
    <div class="picker">
      <div class="path-row">
        <input
          ref={field}
          id={id}
          class="field mono path"
          aria-label="Directory"
          placeholder={home ? '~/path/to/project' : '/path/to/project'}
          autocapitalize="none"
          autocomplete="off"
          spellcheck={false}
          enterkeyhint="done"
          value={value}
          onInput={(e) => {
            setTyping(true)
            setMeant(null)
            onChange(e.currentTarget.value)
          }}
          onKeyDown={(e) => {
            // Enter uses the directory typed, as the button does; it starts nothing.
            if (e.key !== 'Enter') return
            e.preventDefault()
            if (usable) close()
            else if (checked && !checked.value && !checked.error) setMeant(path)
          }}
        />
        {up && (
          <IconButton label="Up one level" onClick={() => pick(up)}>
            <Up />
          </IconButton>
        )}
      </div>
      <div class="use">
        {none && <p class="start-note">No directory has this path.</p>}
        <Button disabled={!usable} onClick={close}>
          Use this directory
        </Button>
      </div>
      {lists && parent && (
        <div class="browse">
          {unread && <Notice tone="danger">{explain(listing.error)}</Notice>}
          <ul class="folders list">
            {subdirs.slice(0, shownAtOnce).map((d) => (
              <li key={d.name}>
                <button type="button" class="folder plane-row" onClick={() => pick(`${join(parent, d.name)}/`)}>
                  <Folder />
                  <span class="folder-name">{d.name}</span>
                  {d.repo && (
                    <>
                      {' '}
                      <Tag>git</Tag>
                    </>
                  )}
                </button>
              </li>
            ))}
            {subdirs.length > shownAtOnce && (
              <li class="start-note">{subdirs.length - shownAtOnce} more: type more of the name.</li>
            )}
            {!!subdirs.length && listing?.value?.truncated && (
              <li class="start-note">tmag lists only part of a directory this large: type more of the name.</li>
            )}
            {listing?.value && !subdirs.length && (listing.value.truncated || !typed?.prefix) && (
              <li class="start-note none">
                {listing.value.truncated
                  ? 'Nothing tmag lists here starts so, and it lists only part of a directory this large. Type the whole name.'
                  : 'It holds no directory.'}
              </li>
            )}
          </ul>
        </div>
      )}
      {recent.length > 0 && (
        <Recent
          c={c}
          dirs={recent}
          home={home}
          lists={lists}
          use={(d) => {
            moved.current = 'out'
            pick(d, false)
          }}
        />
      )}
    </div>
  )
}

// Recent is the places agents ran in, a row each: the project and the
// branch its work tree has, worktrees by theirs, and the path, which keeps
// its end where it is cut; where projects name alike, the part of each
// path that tells it from the others. A place picked is the one used.
function Recent({
  c,
  dirs,
  home,
  lists,
  use,
}: {
  c: Computer
  dirs: string[]
  home: string | undefined
  lists: boolean
  use: (dir: string) => void
}) {
  const shown = dirs.map((d) => ({ d, w: where(d, c.repoAt(d)), path: tilde(d, home) }))
  const ends = aparts(shown.map(({ w, path }) => ({ name: w.name, path })))
  return (
    <div class="recent">
      <p class="recent-label">{lists ? 'Recent' : 'Where its sessions run'}</p>
      <ul class="folders list">
        {shown.map(({ d, w, path }, i) => (
          <li key={d}>
            <button type="button" class="folder placed plane-row" onClick={() => use(d)}>
              <Placed w={w} path={path} apart={ends.get(i)} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
