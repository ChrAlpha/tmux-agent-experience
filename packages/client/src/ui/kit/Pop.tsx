import { type ComponentChildren, createContext, type Ref } from 'preact'
import { useCallback, useContext, useEffect, useId, useRef, useState } from 'preact/hooks'
import { cls } from './cls'
import { Icon } from './Icon'

/** Closes the popover that holds what reads it. */
const Close = createContext<() => void>(() => {})

/** What a popover's anchor is given: whether it is open, the way to open or close it, and what its control carries. */
export interface Anchor {
  open: boolean
  toggle: () => void
  ref: Ref<HTMLButtonElement>
  popovertarget: string
  'aria-expanded': boolean
  'aria-haspopup': 'menu' | 'dialog'
}

const focusable = '[role^=menuitem], input:not(:disabled), button:not(:disabled)'

// Pop is a popover beside the control that opens it, solid, so it never
// lays glass on glass: a menu of what may be done, or what the control
// says more of. It is the browser's popover, over everything in the top
// layer and placed by its anchor, flipped where the window has no room:
// its control opens and closes it, and a press outside it or Escape closes
// it too. It grows out of its control's corner and is gone at once when it
// closes, as a menu goes. A choice in its menu closes it, and that and
// Escape give the focus back to its control.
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
  const id = useId()
  const [open, setOpen] = useState(false)
  const control = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const close = useCallback(() => {
    if (pop.current?.matches(':popover-open')) pop.current.hidePopover()
    control.current?.focus()
  }, [])
  // The popover says whether it shows, whoever opens or closes it: what it
  // holds is drawn as it is about to show, before it does, and only while
  // it shows; once it shows, its first choice, or field, takes the focus,
  // unless the focus went into it meanwhile.
  const toggling = (e: { newState: string }) => setOpen(e.newState === 'open')
  const toggled = (e: { newState: string }) => {
    const el = pop.current
    if (e.newState !== 'open' || !el || el.contains(document.activeElement)) return
    el.querySelector<HTMLElement>(focusable)?.focus({ preventScroll: true })
  }
  // Escape closes the popover while it shows, the focus in it or still on
  // its control, and nothing under it: a sheet it opened on stays.
  const root = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = root.current
    const dismiss = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !pop.current?.matches(':popover-open')) return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    el?.addEventListener('keydown', dismiss)
    return () => el?.removeEventListener('keydown', dismiss)
  }, [close])
  // Arrows move between a menu's choices.
  const keys = (e: KeyboardEvent) => {
    if (!menu || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return
    const items = [...(pop.current?.querySelectorAll<HTMLElement>('[role^=menuitem]') ?? [])]
    if (!items.length) return
    e.preventDefault()
    const at = items.indexOf(document.activeElement as HTMLElement)
    const by = e.key === 'ArrowDown' ? 1 : -1
    items[(at + by + items.length) % items.length]?.focus()
  }
  const kind = {
    ref: pop,
    id,
    popover: 'auto' as const,
    class: cls('pop', `pop-${align}`, up && 'pop-up', name),
    'aria-label': label,
    onBeforeToggle: toggling,
    onToggle: toggled,
    onKeyDown: keys,
  }
  const body = open && (
    <Close.Provider value={close}>{typeof children === 'function' ? children(close) : children}</Close.Provider>
  )
  return (
    <span ref={root} class="pop-anchor" style={{ '--anchor': `--${id}` }}>
      {anchor({
        open,
        toggle: () => pop.current?.togglePopover(),
        ref: control,
        popovertarget: id,
        'aria-expanded': open,
        'aria-haspopup': menu ? 'menu' : 'dialog',
      })}
      {menu ? (
        <div {...kind} role="menu">
          {body}
        </div>
      ) : (
        <div {...kind} role="dialog">
          {body}
        </div>
      )}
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
