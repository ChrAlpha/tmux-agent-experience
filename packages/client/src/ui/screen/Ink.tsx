import type { Run } from '../../ansi'
import { cls } from '../kit/cls'
import { cells, colour } from './ink'

// Cells is a run's text, each glyph the mono face may lack held to its
// columns, the rest as it is.
function Cells({ text }: { text: string }) {
  return (
    <>
      {cells(text).map((c, i) =>
        typeof c === 'string' ? (
          c
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: a run's cells are its columns
          <span key={i} class={c.wide ? 'w2' : 'w1'}>
            {c.glyph}
          </span>
        ),
      )}
    </>
  )
}

// Span is a run of text in its style. Its colours are set as properties,
// which the page's Content-Security-Policy allows where a style attribute
// it would not; reversed, it takes the ink's where it names none.
function Span({ r }: { r: Run }) {
  const s = r.style
  let fg = s.fg === undefined ? undefined : colour(s.fg)
  let bg = s.bg === undefined ? undefined : colour(s.bg)
  if (s.reverse) [fg, bg] = [bg ?? 'var(--ink)', fg ?? 'var(--ink-text)']
  if (!fg && !bg && !s.bold && !s.dim && !s.italic && !s.underline && !s.strikethrough) return <Cells text={r.text} />
  return (
    <span
      class={cls(
        s.bold && 'sgr-b',
        s.dim && 'sgr-d',
        s.italic && 'sgr-i',
        s.underline && 'sgr-u',
        s.strikethrough && 'sgr-s',
      )}
      style={{ color: fg, backgroundColor: bg }}
    >
      <Cells text={r.text} />
    </span>
  )
}

// InkLines are a screen's lines, a row each, in their terminal's colours:
// one the pane wrapped, which tmux gives as one, wraps at the pane's width
// again, as the pane shows it.
export function InkLines({ lines }: { lines: Run[][] }) {
  return (
    <>
      {lines.map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a screen's lines are its rows
        <div key={i} class="ink-ln">
          {line.map((r, j) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a line's runs are its columns
            <Span key={j} r={r} />
          ))}
        </div>
      ))}
    </>
  )
}
