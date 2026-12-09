import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Failure } from '../../api'
import type { Computer } from '../../computer'
import { explain } from '../../explain'
import { aparts, expand, tilde, where } from '../../places'
import { beside, chosen, missing } from '../../start'
import { now } from '../../store'
import { agentName, ago } from '../../view'
import { Button, IconButton } from '../kit/Button'
import { Glyph } from '../kit/Glyph'
import { Icon } from '../kit/Icon'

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

// Dirs is where the person chooses the directory an agent starts in, open
// under the sentence that names it: a path that completes from the
// directories in it as it is typed, with the way up beside it, and the
// places sessions ran in lately, where the computer lists them; else the
// directories its sessions and panes run in now. A directory picked from a
// list goes to onChoose too: one browsed into is completed further, a place
// is used at once. The path has the id given, for the sheet to bring the
// person back to it, marked where invalid says the sheet told them to mend
// it, and takes the keyboard as it opens when grab says so. While the
// computer is asked, a spinner says so, and a list waiting for the
// directory browsed into keeps the rows it showed, dimmed and out of reach,
// so that nothing under them moves until they are replaced.
export function Dirs({
  id,
  c,
  value,
  onChange,
  onChoose,
  onClose,
  grab,
  invalid,
}: {
  id: string
  c: Computer
  value: string
  /** What the person typed or browsed to, and whether the picker stays open. */
  onChange: (typed: string, open?: boolean) => void
  onChoose: () => void
  onClose: () => void
  grab: boolean
  invalid: boolean
}) {
  const lists = c.can('dirs')
  // Until the person types, the picker offers the places; once they type,
  // the directories their path completes in.
  const [typing, setTyping] = useState(false)
  const places = c.places.value.value
  const home = places?.home
  const path = chosen(value, home)
  const typed = typing || value.endsWith('/') ? completing(expand(value, home)) : null
  const parent = typed?.parent
  useEffect(() => {
    if (lists && parent) c.loadDir(parent)
  }, [c, lists, parent])

  const field = useRef<HTMLInputElement>(null)
  // Where the computer lists directories, a path is used once it said the
  // path is one; elsewhere, as typed, for tmag start to say.
  const checked = lists && path.startsWith('/') ? c.dirOf(path).value : undefined
  const usable = path.startsWith('/') && (!lists || (!!checked?.value && !missing(c, path)))
  // Enter on a path the computer has yet to say is a directory uses it once
  // it says so.
  const [meant, setMeant] = useState<string | null>(null)
  const use = () => {
    setMeant(null)
    onChoose()
    onClose()
  }
  useEffect(() => {
    if (meant === path && usable) use()
  })
  // biome-ignore lint/correctness/useExhaustiveDependencies: the field takes the keyboard once, as the picker opens
  useLayoutEffect(() => {
    const el = field.current
    if (!el) return
    if (grab) {
      el.focus({ preventScroll: true })
      el.setSelectionRange(el.value.length, el.value.length)
    }
    // The path shows its end, where the directory's name is.
    el.scrollLeft = el.scrollWidth
  }, [])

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
  // While the directory browsed into is read, the rows shown last stay: they
  // name another directory's, so they take no press.
  const reading = !!listing && !listing.value && !listing.error
  const held = useRef(subdirs)
  if (!parent) held.current = []
  else if (!reading) held.current = subdirs
  const rows = reading ? held.current : subdirs
  // The computer is asked for the directory browsed into, or for the path
  // Enter used before it said the path is one.
  const asking = reading || (meant === path && !!checked && !checked.value && !checked.error)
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
    onChoose()
  }
  return (
    <fieldset
      class="lc-dirs"
      id={`${id}-picker`}
      aria-label="Choose a directory"
      onKeyDown={(e) => {
        // Escape closes the picker, not the sheet.
        if (e.key !== 'Escape' || e.defaultPrevented) return
        e.preventDefault()
        onClose()
      }}
    >
      <div class="lc-path">
        <input
          ref={field}
          id={id}
          class="field mono"
          aria-label="Directory"
          aria-invalid={invalid || undefined}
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
            // Enter uses the directory typed, as the button does; it starts
            // nothing. With Cmd or Ctrl it is the sheet's, which starts.
            if (e.key !== 'Enter' || e.metaKey || e.ctrlKey) return
            e.preventDefault()
            if (usable) use()
            else if (checked && !checked.value && !checked.error) setMeant(path)
          }}
        />
        {up && <IconButton icon="up" label="Up one level" onClick={() => pick(up)} />}
      </div>
      <div class="lc-use">
        {none && <p class="lc-note">No directory has this path.</p>}
        <span class="sp" />
        {asking && <span class="spin" aria-hidden="true" />}
        <Button size="sm" disabled={!usable} onClick={use}>
          Use this directory
        </Button>
      </div>
      {lists && parent && (
        <div class="lc-browse">
          {unread && <p class="lc-note is-failed">{explain(listing.error)}</p>}
          <ul class="lc-list" aria-busy={reading} inert={reading || undefined}>
            {rows.slice(0, shownAtOnce).map((d) => (
              <li key={d.name}>
                <button type="button" class="lc-row lc-folder" onClick={() => pick(`${join(parent, d.name)}/`)}>
                  <span class="lc-folder-name">{d.name}</span>
                  {d.repo && <span class="tag">git</span>}
                  <span class="sp" />
                  <Icon name="chev-r" size="sm" class="i-dim" />
                </button>
              </li>
            ))}
          </ul>
          {subdirs.length > shownAtOnce && (
            <p class="lc-note">{subdirs.length - shownAtOnce} more: type more of the name.</p>
          )}
          {!!subdirs.length && listing?.value?.truncated && (
            <p class="lc-note">tmag lists only part of a directory this large: type more of the name.</p>
          )}
          {listing?.value && !subdirs.length && (listing.value.truncated || !typed?.prefix) && (
            <p class="lc-note lc-none">
              {listing.value.truncated
                ? 'Nothing tmag lists here starts so, and it lists only part of a directory this large. Type the whole name.'
                : 'It holds no directory.'}
            </p>
          )}
        </div>
      )}
      {recent.length > 0 && (
        <Recent
          c={c}
          dirs={recent}
          home={home}
          lists={lists}
          use={(d) => {
            pick(d, false)
          }}
        />
      )}
    </fieldset>
  )
}

// Recent is the places agents ran in, a row each: the project and the
// branch its work tree has, worktrees by theirs, and the path, which keeps
// its end where it is cut; where projects name alike, the part of each
// path that tells it from the others; when an agent last ran there, and
// the agents that run in its work tree now. A place picked is the one used.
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
  const at = new Map((c.places.value.value?.recent ?? []).map((p) => [p.dir, p.at]))
  const shown = dirs.map((d) => ({ d, w: where(d, c.repoAt(d)), path: tilde(d, home) }))
  const ends = aparts(shown.map(({ w, path }) => ({ name: w.name, path })))
  return (
    <div class="lc-recent">
      <p class="lc-label">{lists ? 'Recent' : 'Where its sessions run'}</p>
      <ul class="lc-list">
        {shown.map(({ d, w, path }, i) => {
          const there = beside(c, d)
          const apart = ends.get(i)
          const when = at.get(d)
          return (
            <li key={d}>
              <button type="button" class="lc-row lc-place" onClick={() => use(d)}>
                <Glyph kind="place" label={false} />
                <span class="lc-place-main">
                  <span class="lc-place-t">
                    <span class="lc-place-name">{w.name}</span>
                    {(w.branch || w.sub) && (
                      <span class={w.worktree ? 'lc-branch is-tree' : 'lc-branch'}>
                        {[w.branch, w.sub].filter(Boolean).join(' · ')}
                      </span>
                    )}
                  </span>
                  <span class="lc-place-m">
                    {apart ? (
                      <span class="lc-place-path mono">{apart}</span>
                    ) : (
                      <span class="lc-place-path mono">
                        <bdi>{path}</bdi>
                      </span>
                    )}
                    {there.length > 0 && (
                      <span class="lc-place-busy">
                        {there.length === 1
                          ? `${agentName(there[0] ?? '')} runs here`
                          : `${there.length} agents run here`}
                      </span>
                    )}
                  </span>
                </span>
                {when && <span class="lc-place-at num">{ago(when, now.value)}</span>}
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
