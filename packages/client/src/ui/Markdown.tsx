import './Markdown.css'
import { useMemo } from 'preact/hooks'
import { markdown } from '../markdown'
import { cls } from './kit/cls'
import type { Say } from './kit/Snackbar'

// Markdown is what an agent wrote, rendered: the only place the page sets
// HTML. A block of code copies itself, where the browser lets the page
// write to the clipboard.
export function Markdown({ src, class: name, say }: { src: string; class?: string; say?: Say }) {
  const html = useMemo(() => markdown(src), [src])
  const copies = typeof navigator.clipboard?.writeText === 'function'
  const copy = (e: MouseEvent) => {
    const button = (e.target as HTMLElement | null)?.closest('[data-copy]')
    if (!button) return
    const code = button.closest('figure')?.querySelector('code')?.textContent ?? ''
    navigator.clipboard.writeText(code).then(
      () => say?.('Copied'),
      () => say?.('The browser did not let the page copy it.', true),
    )
  }
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it hears the clicks of the Copy buttons inside, which keys press as any button
    // biome-ignore lint/a11y/useKeyWithClickEvents: the buttons inside take their keys themselves
    <div
      class={cls('md', copies && 'copies', name)}
      onClick={copies ? copy : undefined}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: markdown-it, with HTML off, escapes all the text it is given
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
