import type { ComponentChildren } from 'preact'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { wide } from '../frame'
import { IconButton } from './Button'
import { cls } from './cls'
import { Toast } from './say'

// Sheet is what the person does over the page, a dialog that leaves the
// page as it was: centred near the top beside a list, risen from the foot
// on a phone, where what the page says shows over it, as the page it
// covers would. Its scrim, its close button and Escape close it; it takes
// the focus as it opens, on what asks for it (autofocus) or on itself, and
// gives it back to what had it as it closes.
export function Sheet({
  title,
  onClose,
  children,
  foot,
  class: name,
}: {
  title: ComponentChildren
  onClose: () => void
  children: ComponentChildren
  foot?: ComponentChildren
  class?: string
}) {
  const id = useId()
  const box = useRef<HTMLDivElement>(null)
  const closing = useRef(onClose)
  closing.current = onClose
  // What had the focus, read as the sheet first draws, before the page it
  // covers turns inert and gives the focus up.
  const [opener] = useState(() => document.activeElement)
  // It takes the focus as it is put on the page, before it paints, so
  // nothing typed into it as it shows goes elsewhere.
  useLayoutEffect(() => {
    const el = box.current
    ;(el?.querySelector<HTMLElement>('[autofocus]') ?? el)?.focus({ preventScroll: true })
  }, [])
  // It gives the focus back after it is gone, once the page it covered is
  // no longer inert: a layout effect's cleanup runs before that.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      closing.current()
    }
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('keydown', key)
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true })
    }
  }, [opener])
  const desk = wide.value
  return (
    <div class={cls('ov', desk ? 'ov-d' : 'ov-p', 'anim')}>
      <div class="scrim" onClick={() => closing.current()} aria-hidden="true" />
      <div ref={box} class={cls('sheet', name)} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}>
        {!desk && <div class="grabber" aria-hidden="true" />}
        <div class="sh-head">
          <h2 class="sh-t" id={id}>
            {title}
          </h2>
          <span class="sp" />
          <IconButton icon="x" label="Close" onClick={() => closing.current()} />
        </div>
        <div class="sh-body">{children}</div>
        {foot && <div class="sh-foot">{foot}</div>}
        {!desk && <Toast />}
      </div>
    </div>
  )
}
