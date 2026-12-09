import { type ComponentChildren, createContext, type Ref } from 'preact'
import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { cls } from './cls'
import { Icon } from './Icon'
import { useLeaving } from './leave'

/** Closes the popover that holds what reads it. */
const Close = createContext<() => void>(() => {})

/** What a popover's anchor is given: whether it is open, the way to open or close it, and its element. */
export interface Anchor {
  open: boolean
  toggle: () => void
  ref: Ref<HTMLButtonElement>
  'aria-expanded': boolean
  'aria-haspopup': 'menu' | 'dialog'
}

// Pop is a popover under the control that opens it, solid, so it never
// lays glass on glass: a menu of what may be done, or what the control
// says more of. It grows out of its control and goes back into it. A press
// outside it, Escape, or a choice in its menu closes it, and the last two
// give the focus back to its control. It takes the keys and the focus
// before it paints, so no key pressed as it shows reaches what holds it.
export function Pop({
  anchor,
  children,
  align = 'left',
  up,
  menu = true,
  class: name,
  label,
}: {
  anchor: (a: Anchor) => ComponentChildren
  children: ComponentChildren | ((close: () => void) => ComponentChildren)
  align?: 'left' | 'right'
  up?: boolean
  menu?: boolean
  class?: string
  label?: string
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  const control = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const close = useCallback(() => {
    setOpen(false)
    control.current?.focus()
  }, [])
  useLayoutEffect(() => {
    if (!open) return
    const first = pop.current?.querySelector<HTMLElement>(
      '[role^=menuitem], input:not(:disabled), button:not(:disabled)',
    )
    first?.focus({ preventScroll: true })
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
        return
      }
      if (!menu || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return
      const items = [...(pop.current?.querySelectorAll<HTMLElement>('[role^=menuitem]') ?? [])]
      if (!items.length) return
      e.preventDefault()
      const at = items.indexOf(document.activeElement as HTMLElement)
      const by = e.key === 'ArrowDown' ? 1 : -1
      items[(at + by + items.length) % items.length]?.focus()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', key, true)
    }
  }, [open, menu, close])
  const { shown, leaving } = useLeaving(open || null, pop)
  const kind = {
    ref: pop,
    class: cls('pop', `pop-${align}`, up && 'pop-up', leaving && 'out', name),
    inert: leaving || undefined,
    'aria-label': label,
  }
  return (
    <span class="pop-anchor" ref={box}>
      {anchor({
        open,
        toggle: () => setOpen((o) => !o),
        ref: control,
        'aria-expanded': open,
        'aria-haspopup': menu ? 'menu' : 'dialog',
      })}
      {shown &&
        (menu ? (
          <div {...kind} role="menu">
            <Close.Provider value={close}>{typeof children === 'function' ? children(close) : children}</Close.Provider>
          </div>
        ) : (
          <div {...kind} role="dialog">
            <Close.Provider value={close}>{typeof children === 'function' ? children(close) : children}</Close.Provider>
          </div>
        ))}
    </span>
  )
}

// Item is a choice in a popover's menu, which closes it once chosen; one of
// a menu that picks one of several says whether it is the one picked, and
// leads with a check if it is. One that cannot be chosen now still takes
// the focus, as a menu's items do, so what it says of why is read.
export function Item({
  onSelect,
  children,
  disabled,
  danger,
  checked,
}: {
  onSelect: () => void
  children: ComponentChildren
  disabled?: boolean
  danger?: boolean
  checked?: boolean
}) {
  const close = useContext(Close)
  const item = {
    type: 'button' as const,
    class: cls('pop-item', danger && 'is-danger'),
    'aria-disabled': disabled || undefined,
    onClick: () => {
      if (disabled) return
      close()
      onSelect()
    },
  }
  if (checked === undefined)
    return (
      <button {...item} role="menuitem">
        {children}
      </button>
    )
  return (
    <button {...item} role="menuitemradio" aria-checked={checked}>
      <Icon name="check" class="pop-mark" />
      {children}
    </button>
  )
}

/** Sep separates groups of a menu's items. */
export const Sep = () => <hr class="pop-sep" />
