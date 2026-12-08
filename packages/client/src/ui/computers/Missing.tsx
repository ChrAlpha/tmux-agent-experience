import type { ComponentChildren } from 'preact'
import type { Computer } from '../../computer'
import { explain } from '../../explain'
import { hash } from '../../route'
import { linked, title } from '../../store'
import { wide } from '../frame'
import { Button } from '../kit/Button'
import { Icon } from '../kit/Icon'
import { Page, Stage } from '../shell/Frame'

// Framed is what a link opens that shows no session of a computer: beside
// the list, a stage named for it; on a phone, a page with the way back.
function Framed({ name, children }: { name: string; children: ComponentChildren }) {
  if (wide.value)
    return (
      <Stage head={<h1 class="sh-title">{name}</h1>}>
        <div class="lens-pane">{children}</div>
      </Stage>
    )
  return (
    <Page title={name}>
      <div class="p-body">{children}</div>
    </Page>
  )
}

// Missing is a link to a computer the page does not work with: what it
// would take to open it, which is adding that computer, as a stage or page
// of its own, or bare, in a frame of another's, as the start sheet's. Once
// added, the page goes on to what the link names.
export function Missing({ name, bare }: { name: string; bare?: boolean }) {
  const which = name ? `a computer named ${name}` : `the computer at ${location.host}`
  const said = (
    <div class="gone">
      <Icon name="computer" class="gone-mark" />
      <p class="gone-s">This page does not work with {which}. Add it to open what it links to.</p>
      <Button
        kind="primary"
        onClick={() => {
          linked.value = { hash: location.hash, name }
          location.hash = hash({ name: 'add' })
        }}
      >
        Add it
      </Button>
    </div>
  )
  return bare ? said : <Framed name={name || location.host}>{said}</Framed>
}

// Nameless is a link to a computer that does not say which computer it is,
// of which the page shows nothing: why, or that it asks.
export function Nameless({ c }: { c: Computer }) {
  const p = c.problem.value
  return (
    <Framed name={title(c)}>
      <div class="gone" aria-busy={!p}>
        {p ? <Icon name="info" class="gone-mark is-failed" /> : <span class="spin gone-spin" aria-hidden="true" />}
        <p class="gone-s">{p ? explain(p) : 'Asking the computer which it is…'}</p>
      </div>
    </Framed>
  )
}
