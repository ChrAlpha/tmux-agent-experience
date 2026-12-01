import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { More } from '../icons'
import { cls } from './cls'
import { Paper } from './Paper'

/** What a menu offers: something to do or a place to go, or why it cannot be done now. */
export interface MenuItem {
  label: string
  onSelect?: () => void
  href?: string
  /** Why it cannot be done now; the item shows it and does nothing. */
  unless?: string
}

// refocus gives the focus back to the glyph of a menu.
const refocus = (menu: HTMLElement | null) =>
  menu?.querySelector<HTMLButtonElement>('.menu-button')?.focus({ preventScroll: true })

// Menu holds what a screen offers less often than what its bar shows: a
// glyph that opens a list on paper, which a choice, a tap outside, Escape
// or leaving closes. A choice and Escape give the focus back to the glyph,
// before the list goes.
export function Menu({ label = 'More', items }: { label?: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  // It hears taps and keys while it is open, and not a moment after.
  useLayoutEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => root.current?.contains(e.target as Node) || setOpen(false)
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      refocus(root.current)
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  useLayoutEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>('[role=menuitem]:not([aria-disabled=true])')?.focus()
  }, [open])
  // The arrows move between what the menu offers, as in any menu.
  const move = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const all = [...(list.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]
    const at = all.indexOf(document.activeElement as HTMLElement)
    all[(at + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus()
  }
  return (
    <div class="menu" ref={root}>
      <button
        type="button"
        class="icon-btn menu-button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <More />
      </button>
      {open && (
        <Paper class="menu-list" depth={8}>
          <div role="menu" class="menu-items" ref={list} aria-label={label} onKeyDown={move}>
            {items.map((item) => {
              const body = (
                <>
                  <span class="menu-label">{item.label}</span>
                  {item.unless && <span class="menu-hint">{item.unless}</span>}
                </>
              )
              return item.href && !item.unless ? (
                <a key={item.label} role="menuitem" class="menu-item" href={item.href} onClick={() => setOpen(false)}>
                  {body}
                </a>
              ) : (
                <button
                  key={item.label}
                  type="button"
                  role="menuitem"
                  class={cls('menu-item', item.unless && 'unless')}
                  aria-disabled={!!item.unless}
                  onClick={() => {
                    if (item.unless) return
                    refocus(root.current)
                    setOpen(false)
                    item.onSelect?.()
                  }}
                >
                  {body}
                </button>
              )
            })}
          </div>
        </Paper>
      )}
    </div>
  )
}
