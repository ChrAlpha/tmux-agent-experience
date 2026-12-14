import { type ComponentChildren, Fragment } from 'preact'
import { cls } from './cls'

// Meta is the parts of a line of what else says most of something, a row's
// second line or a head's, apart by a middle dot, with spaces that keep its
// words apart for whatever reads them. Where the line has no room, its facts
// stay whole and the parts whose words have no bound, each a Long, give way.
export function Meta({
  parts,
  class: name = 'row-meta',
}: {
  parts: (ComponentChildren | false | null | undefined | '')[]
  class?: string
}) {
  const shown = parts.filter((p) => p !== false && p !== null && p !== undefined && p !== '')
  return (
    <span class={cls('meta-line', name)}>
      {shown.map((p, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a line's parts keep their places
        <Fragment key={i}>
          {i > 0 && <span class="dot">{' · '}</span>}
          {p}
        </Fragment>
      ))}
    </span>
  )
}

// Long is a part of a line whose words have no bound: a name, a path, what
// an agent is at or what went wrong. It gives way to the rest of its line,
// ending in an ellipsis, a path at its start so that its last part stays in
// sight.
export function Long({
  path,
  class: name,
  title,
  children,
}: {
  path?: boolean
  class?: string
  title?: string
  children: ComponentChildren
}) {
  return (
    <span class={cls('long', path && 'is-path', name)} title={title}>
      {path ? <bdi>{children}</bdi> : children}
    </span>
  )
}
