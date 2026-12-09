import { Icon } from './Icon'

// CopyLabel is what a control that copies says: Copy, and for a moment once
// it copied, Copied with a check, where the person pressed it. A block of
// code an agent wrote says it in the same markup (markdown.ts).
export const CopyLabel = () => (
  <>
    <Icon name="copy" size="sm" class="cp-ready" />
    <Icon name="check" size="sm" class="cp-done" />
    <span class="cp-ready">Copy</span>
    <span class="cp-done">Copied</span>
  </>
)

const shown = new WeakMap<Element, ReturnType<typeof setTimeout>>()

// showCopied has a control that copies say it did, for a moment.
export function showCopied(el: Element | null | undefined) {
  if (!el) return
  clearTimeout(shown.get(el))
  el.classList.add('is-copied')
  shown.set(
    el,
    setTimeout(() => el.classList.remove('is-copied'), 1500),
  )
}
