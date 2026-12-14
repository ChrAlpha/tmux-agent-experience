import { type ComponentChildren, Fragment } from 'preact'
import { cls } from './cls'

// Meta is the parts of a line of what else says most of something, a row's
// second line or a head's, apart by a middle dot, with spaces that keep its
// words apart for whatever reads them.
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
          {typeof p === 'string' ? <span>{p}</span> : p}
        </Fragment>
      ))}
    </span>
  )
}

// Path is a path on one line that keeps its end in sight: where it has no
// room, it gives way at its start.
export function Path({ class: name, children }: { class?: string; children: ComponentChildren }) {
  return (
    <span class={cls('path', name)}>
      <bdi>{children}</bdi>
    </span>
  )
}
