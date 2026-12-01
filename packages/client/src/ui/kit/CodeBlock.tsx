import { say } from './Snackbar'

// CodeBlock is a block of code the page gives the person to run or to paste
// at the computer, drawn as Markdown draws one an agent wrote (src/markdown.ts
// makes the same figure): its language over it, with a way to copy it where
// the browser lets the page write to the clipboard. Its lines wrap rather
// than scroll sideways.
export function CodeBlock({ code, lang, what }: { code: string; lang: string; what: string }) {
  const copies = typeof navigator.clipboard?.writeText === 'function'
  const copy = () =>
    navigator.clipboard.writeText(code).then(
      () => say('Copied'),
      () => say('The browser did not let the page copy it.', true),
    )
  return (
    <figure class="code-block">
      <figcaption>
        <span class="code-lang">{lang}</span>
        {copies && (
          <button type="button" class="btn compact neutral" aria-label={`Copy ${what}`} onClick={copy}>
            Copy
          </button>
        )}
      </figcaption>
      <pre>
        <code>{code}</code>
      </pre>
    </figure>
  )
}
