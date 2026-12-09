import { CopyLabel, showCopied } from '../kit/copy'
import { say } from '../kit/say'

// Code is a block of code the page gives the person to run or to paste at a
// computer, drawn as a reply's code is: its language over it, with a way to
// copy it where the browser lets the page write to the clipboard, which
// says where it was pressed that it copied. In a sheet its lines wrap
// rather than scroll sideways.
export function Code({ code, lang, what }: { code: string; lang: string; what: string }) {
  const copies = typeof navigator.clipboard?.writeText === 'function'
  const copy = (e: MouseEvent) => {
    const button = e.currentTarget as HTMLElement
    navigator.clipboard.writeText(code).then(
      () => {
        showCopied(button)
        say('Copied')
      },
      () => say('The browser did not let the page copy it.', true),
    )
  }
  return (
    <figure class="code">
      <figcaption class="code-head">
        <span class="code-lang">{lang}</span>
        {copies && (
          <button type="button" class="code-copy" aria-label={`Copy ${what}`} onClick={copy}>
            <CopyLabel />
          </button>
        )}
      </figcaption>
      <pre>
        <code>{code}</code>
      </pre>
    </figure>
  )
}
