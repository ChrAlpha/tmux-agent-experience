import { type ComponentChildren, Fragment } from 'preact'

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
    <span class={name}>
      {shown.map((p, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a line's parts keep their places
        <Fragment key={i}>
          {i > 0 && (
            <>
              {' '}
              <span class="dot">·</span>{' '}
            </>
          )}
          {p}
        </Fragment>
      ))}
    </span>
  )
}
