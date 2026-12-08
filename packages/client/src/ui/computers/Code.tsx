import { Icon } from '../kit/Icon'
import { say } from '../kit/say'

// Code is a block of code the page gives the person to run or to paste at a
// computer, drawn as a reply's code is: its language over it, with a way to
// copy it where the browser lets the page write to the clipboard. In a
// sheet its lines wrap rather than scroll sideways.
export function Code({ code, lang, what }: { code: string; lang: string; what: string }) {
  const copies = typeof navigator.clipboard?.writeText === 'function'
  const copy = () =>
    navigator.clipboard.writeText(code).then(
      () => say('Copied'),
      () => say('The browser did not let the page copy it.', true),
    )
  return (
    <figure class="code">
      <figcaption class="code-head">
        <span class="code-lang">{lang}</span>
        {copies && (
          <button type="button" class="code-copy" aria-label={`Copy ${what}`} onClick={copy}>
            <Icon name="copy" size="sm" />
            <span>Copy</span>
          </button>
        )}
      </figcaption>
      <pre>
        <code>{code}</code>
      </pre>
    </figure>
  )
}
