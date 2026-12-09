import type { ComponentChildren } from 'preact'
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { wide } from '../frame'
import { IconButton } from './Button'
import { cls } from './cls'
import { Leaving } from './leave'
import { Toast } from './say'

// Sheet is what the person does over the page, a dialog that leaves the
// page as it was: centred near the top beside a list, risen from the foot
// on a phone, where what the page says shows over it, as the page it
// covers would. Its scrim, its close button and Escape close it, and on a
// phone a drag down by its head; it takes the focus as it opens, on what
// asks for it (autofocus) or on itself, and gives it back to what had it
// as it starts to leave, the way it came (`Leaving`).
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
  const leaving = useContext(Leaving)
  // What had the focus, read as the sheet first draws, before the page it
  // covers turns inert and gives the focus up.
  const [opener] = useState(() => document.activeElement)
  // It takes the focus, and Escape, as it is put on the page, before it
  // paints, so nothing pressed as it shows goes elsewhere.
  useLayoutEffect(() => {
    const el = box.current
    ;(el?.querySelector<HTMLElement>('[autofocus]') ?? el)?.focus({ preventScroll: true })
  }, [])
  useLayoutEffect(() => {
    if (leaving) return
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      closing.current()
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [leaving])
  // It gives the focus back as it starts to leave, once the page it covered
  // is no longer inert: a layout effect's cleanup runs before that.
  useEffect(() => {
    if (leaving) return
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true })
    }
  }, [opener, leaving])
  const desk = wide.value
  const drag = useDrag(box, () => closing.current())
  return (
    <div class={cls('ov', desk ? 'ov-d' : 'ov-p', leaving && 'out')} inert={leaving || undefined}>
      <div class="scrim" onClick={() => closing.current()} aria-hidden="true" />
      <div ref={box} class={cls('sheet', name)} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}>
        {!desk && <div class="grabber" aria-hidden="true" {...drag} />}
        <div class="sh-head" {...(desk ? {} : drag)}>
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

// useDrag lets a finger take a phone's sheet down by its head: it follows,
// and past a third of its height, or flicked, the sheet closes from where
// it is; short of that it springs back. A press that does not move, on the
// head's close button as anywhere, stays a press.
function useDrag(sheet: { current: HTMLElement | null }, close: () => void) {
  const from = useRef<{ y: number; t: number; id: number; on: boolean } | null>(null)
  // Let go, the sheet moves from where the finger left it: back to its
  // place, springing, or away as it closes.
  const release = (el: HTMLElement, settling: boolean) => {
    el.classList.remove('is-dragging')
    el.classList.toggle('is-settling', settling)
    el.style.transform = ''
  }
  return {
    onPointerDown: (e: PointerEvent) => {
      if (e.button === 0) from.current = { y: e.clientY, t: e.timeStamp, id: e.pointerId, on: false }
    },
    onPointerMove: (e: PointerEvent) => {
      const el = sheet.current
      const f = from.current
      if (!el || f?.id !== e.pointerId) return
      const dy = Math.max(0, e.clientY - f.y)
      if (!f.on) {
        if (dy < 4) return
        f.on = true
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
        el.classList.remove('is-settling')
        el.classList.add('is-dragging')
      }
      el.style.transform = `translateY(${dy}px)`
    },
    onPointerUp: (e: PointerEvent) => {
      const el = sheet.current
      const f = from.current
      from.current = null
      if (!el || !f?.on) return
      const dy = Math.max(0, e.clientY - f.y)
      const flicked = dy > 24 && dy / Math.max(1, e.timeStamp - f.t) > 0.6
      const away = dy > el.offsetHeight / 3 || flicked
      release(el, !away)
      if (away) close()
    },
    onPointerCancel: () => {
      const f = from.current
      from.current = null
      if (sheet.current && f?.on) release(sheet.current, true)
    },
  }
}
