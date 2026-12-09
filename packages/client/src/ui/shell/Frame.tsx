import type { ComponentChildren, RefObject } from 'preact'
import { useContext, useLayoutEffect, useRef } from 'preact/hooks'
import { back } from '../../store'
import { Notices } from '../computers/Computers'
import { IconButton } from '../kit/Button'
import { cls } from '../kit/cls'
import { Leaving } from '../kit/leave'
import { Toast } from '../kit/say'
import { listHidden } from './state'

// useHeight keeps an element's height in a custom property of another, for
// what scrolls beneath it to keep clear of it: a bar whose height changes
// with what it holds, as a composer that grows.
export function useHeight(part: RefObject<HTMLElement | null>, on: RefObject<HTMLElement | null>, name: string) {
  useLayoutEffect(() => {
    const el = part.current
    const host = on.current
    if (!host) return
    if (!el) {
      host.style.removeProperty(name)
      return
    }
    const set = () => host.style.setProperty(name, `${el.getBoundingClientRect().height}px`)
    const sizes = new ResizeObserver(set)
    sizes.observe(el)
    set()
    return () => sizes.disconnect()
  })
}

// Stage is what the person opened, beside the list: a bar of 48 px that
// says what it is and what may be done with it, what it shows under it, and
// the island at its foot, glass over what scrolls, when it has one. What it
// shows scrolls in its own element, a `.lens-pane`, which keeps clear of
// the island by `--island-h`, the island's height as what it holds grows
// it. While the person hid the list, the bar leads
// with the way to show it again.
export function Stage({
  head,
  island,
  lens,
  class: name,
  children,
}: {
  head: ComponentChildren
  island?: ComponentChildren
  lens?: string
  class?: string
  children: ComponentChildren
}) {
  const body = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  useHeight(bar, body, '--island-h')
  return (
    <section class={cls('d-stage', name)}>
      <header class="d-stage-head">
        {listHidden.value && (
          <IconButton
            class="sh-toggle"
            icon="sidebar"
            label="Show the list"
            title="Show the list ([)"
            onClick={() => (listHidden.value = false)}
          />
        )}
        {head}
      </header>
      <div class={cls('d-stage-body', !!island && 'has-island')} data-lens={lens} ref={body}>
        {children}
        {/* Keyed, the island stays the one it was, its guard included,
            whatever the lens above it shows. */}
        {island && (
          <div key="island" class="island-slot" ref={bar}>
            {island}
          </div>
        )}
      </div>
    </section>
  )
}

// Page is one page of the phone: a glass bar over what scrolls, with the
// way back, what the page is, with what qualifies it under its title or,
// on a page as large as the list, beside it, what may be done there, and the
// lenses it shows under it; what scrolls, in a `.p-body` of its own, which keeps
// clear of the bars by `--head-h` and `--bottom-h`; what stays at its foot;
// and what the page says, over it, which a page that leaves leaves to the
// one that comes. A page on ink draws its bars dark, as
// the screen of a pane under them.
export function Page({
  title,
  sub,
  actions,
  lens,
  bottom,
  up = true,
  large,
  ink,
  class: name,
  children,
}: {
  title: ComponentChildren
  sub?: ComponentChildren
  actions?: ComponentChildren
  lens?: ComponentChildren
  bottom?: ComponentChildren
  up?: boolean
  large?: boolean
  ink?: boolean
  class?: string
  children: ComponentChildren
}) {
  const page = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLElement>(null)
  const foot = useRef<HTMLDivElement>(null)
  const leaving = useContext(Leaving)
  useHeight(head, page, '--head-h')
  useHeight(foot, page, '--bottom-h')
  return (
    <div class={cls('p-page', ink && 'on-ink', name)} ref={page}>
      {children}
      <header class={cls('p-head', large && 'p-head-now', !lens && !large && 'p-head-bare')} ref={head}>
        <div class="p-safe" />
        {large ? (
          <div class="p-nav p-nav-now">
            <h1 class="p-title">{title}</h1>
            {sub}
            <span class="sp" />
            {actions}
          </div>
        ) : (
          <div class="p-nav">
            {up && <IconButton class="p-back" icon="chev-l" label="Back" onClick={back} />}
            <div class="p-tstack">
              <h1 class="p-t">{title}</h1>
              {sub && <div class="p-sub">{sub}</div>}
            </div>
            {actions ?? (up && <span class="p-nav-pad" />)}
          </div>
        )}
        {lens && <div class="p-lensrow">{lens}</div>}
        <Notices />
      </header>
      {/* Keyed, as a stage's island is. */}
      {bottom && (
        <div key="bottom" class="p-bottom" ref={foot}>
          {bottom}
        </div>
      )}
      {!leaving && <Toast />}
    </div>
  )
}
