import './Terminal.css'
import { type DOMAttributes, Fragment } from 'preact'
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { type Colour, columns, type Run, runs } from '../ansi'
import { cls } from './kit/cls'

// The 6 levels of each primary in xterm's 256-colour cube.
const level = [0, 95, 135, 175, 215, 255]

// css is a colour as CSS has it: the 16 a theme sets by name, the rest of
// the 256 by xterm's rule, a true colour as it came.
function css(c: Colour): string {
  if (typeof c === 'string') return c
  if (c < 16) return `var(--t${c})`
  if (c < 232) {
    const i = c - 16
    return `rgb(${level[Math.floor(i / 36)]}, ${level[Math.floor(i / 6) % 6]}, ${level[i % 6]})`
  }
  const g = 8 + 10 * (c - 232)
  return `rgb(${g}, ${g}, ${g})`
}

// Span is a run of text in its style. Its colours are set as properties,
// which the page's Content-Security-Policy allows where a style attribute
// it would not.
function Span({ r }: { r: Run }) {
  const s = r.style
  let fg = s.fg === undefined ? undefined : css(s.fg)
  let bg = s.bg === undefined ? undefined : css(s.bg)
  if (s.reverse) [fg, bg] = [bg ?? 'var(--term-bg)', fg ?? 'var(--term-fg)']
  const plain = !fg && !bg && !s.bold && !s.dim && !s.italic && !s.underline && !s.strikethrough
  if (plain) return <>{r.text}</>
  return (
    <span
      class={cls(s.bold && 'b', s.dim && 'd', s.italic && 'i', s.underline && 'u', s.strikethrough && 's')}
      style={{ color: fg, backgroundColor: bg }}
    >
      {r.text}
    </span>
  )
}

// The bounds of the type a screen is fitted at: past the smallest, lines
// are cut at the right rather than scrolled sideways.
const smallest = 8
const largest = 13

// advance is the width of a column of the terminal's face, as a share of
// its size, measured once.
let advance = 0
function columnWidth(): number {
  if (advance) return advance
  const ctx = document.createElement('canvas').getContext('2d')
  const face = getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'monospace'
  if (ctx) {
    ctx.font = `100px ${face}`
    advance = ctx.measureText('M'.repeat(20)).width / 2000
  }
  if (!(advance > 0.3 && advance < 1)) advance = 0.6
  return advance
}

// useLines reads a screen into lines of runs of styled text: in the colours
// its escapes name where it has them, else its text as it is.
function useLines(text: string, ansi?: string): Run[][] {
  return useMemo(
    () => (ansi === undefined ? text.split('\n').map((t) => [{ text: t, style: {} }]) : runs(ansi)),
    [text, ansi],
  )
}

// Terminal shows what a pane shows, in the colours its escapes name, its
// columns fitted to the width it has: past the smallest size, its rows are
// cut at the right, where they fade out, and a note under them says so.
// tmux gives a line the pane wrapped as one line, which wraps here again at
// the pane's width, as the pane shows it. Agents draw their own cursor, so
// the page draws none. tmag leaves out the blank rows under the last, so a
// short screen shows at the top of the room it is given. One that hears
// keys takes the focus, and what is pressed and pasted there.
export function Terminal({
  text,
  ansi,
  width,
  hears,
}: {
  text: string
  ansi?: string
  width?: number
  hears?: Pick<DOMAttributes<HTMLPreElement>, 'onKeyDown' | 'onPaste'>
}) {
  const lines = useLines(text, ansi)
  const cols = width ?? Math.max(1, ...lines.map((l) => l.reduce((n, r) => n + columns(r.text), 0)))
  const box = useRef<HTMLPreElement>(null)
  const [size, setSize] = useState(largest)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    // The room is the box's content, inside the padding its screen gives it.
    const fitColumns = () => {
      const pad = getComputedStyle(el)
      const room = el.clientWidth - Number.parseFloat(pad.paddingLeft) - Number.parseFloat(pad.paddingRight)
      const wants = room / ((cols + 0.5) * columnWidth())
      setSize(Math.max(smallest, Math.min(largest, Math.floor(wants * 4) / 4)))
      setClipped(wants < smallest)
    }
    fitColumns()
    const resized = new ResizeObserver(fitColumns)
    resized.observe(el)
    return () => resized.disconnect()
  }, [cols])
  return (
    <>
      <pre
        class={cls('terminal', clipped && 'cut')}
        ref={box}
        style={{ fontSize: `${size}px` }}
        {...(hears && { ...hears, tabIndex: 0, 'aria-label': 'Terminal' })}
      >
        <code class="rows" style={{ '--cols': String(cols) }}>
          {lines.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a screen's lines are its rows
            <Fragment key={i}>
              {line.map((r, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a line's runs are its columns
                <Span key={j} r={r} />
              ))}
              {i < lines.length - 1 && '\n'}
            </Fragment>
          ))}
        </code>
      </pre>
      {clipped && <p class="terminal-note">Lines wider than this screen are cut at the right.</p>}
    </>
  )
}
