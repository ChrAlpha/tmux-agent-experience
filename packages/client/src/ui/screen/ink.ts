import { type Colour, columns, type Run, runs } from '../../ansi'

// What a pane's screen is drawn from: its lines as runs of styled text, the
// colours those name, and the cells of a line, each character held to the
// columns a terminal gives it, so that a glyph the mono face lacks, drawn
// by another face, moves no column after it.

/** The lines of a screen, in the colours its escapes name where it has them, else its text as it is. */
export function linesOf(text: string, ansi?: string): Run[][] {
  const lines = ansi === undefined ? text.split('\n').map((t) => (t ? [{ text: t, style: {} }] : [])) : runs(ansi)
  // A screen ends its last line with a newline, after which no line is.
  if ((ansi ?? text).endsWith('\n') && !lines.at(-1)?.length) lines.pop()
  return lines
}

// The 6 levels of each primary in xterm's 256-colour cube.
const level = [0, 95, 135, 175, 215, 255]

// colour is a colour as CSS has it: the 16 the ink names, the rest of the
// 256 by xterm's rule, a true colour as it came.
export function colour(c: Colour): string {
  if (typeof c === 'string') return c
  if (c < 16) return `var(--t${c})`
  if (c < 232) {
    const i = c - 16
    return `rgb(${level[Math.floor(i / 36)]}, ${level[Math.floor(i / 6) % 6]}, ${level[i % 6]})`
  }
  const g = 8 + 10 * (c - 232)
  return `rgb(${g}, ${g}, ${g})`
}

/** A stretch of a line: text the mono face draws a column a character, or one glyph held to one column or two. */
export type Cell = string | { glyph: string; wide: boolean }

// A mono face draws ASCII, and the box-drawing and block characters TUIs
// draw their frames and bars with, a column each.
const own = (cp: number) => cp < 0x80 || (cp >= 0x2500 && cp <= 0x259f)

// cells splits text into what the mono face draws as it is and the glyphs
// held to their columns: one, or two for what a terminal draws wide. A
// character a terminal draws in none, as a combining mark, goes with the
// one before it.
export function cells(text: string): Cell[] {
  const out: Cell[] = []
  let plain = ''
  for (const ch of text) {
    const n = columns(ch)
    const last = out.at(-1)
    if (n === 0 && !plain && last && typeof last !== 'string') last.glyph += ch
    else if (n === 0 || own(ch.codePointAt(0) ?? 0)) plain += ch
    else {
      if (plain) out.push(plain)
      plain = ''
      out.push({ glyph: ch, wide: n === 2 })
    }
  }
  if (plain) out.push(plain)
  return out
}

// ratio is the width of a column of the mono face as a share of its size,
// measured once, in the page, as the ink draws it.
let ratio = 0

/** The width of a column of the mono face as a share of its size; measuring it sets `--ch-ratio`. */
export function chRatio(): number {
  if (ratio) return ratio
  const probe = document.createElement('span')
  probe.className = 'ink-probe'
  probe.textContent = '0'.repeat(100)
  document.body.append(probe)
  const measured = probe.getBoundingClientRect().width / 100 / 100
  probe.remove()
  ratio = measured > 0.4 && measured < 0.8 ? measured : 0.6
  document.documentElement.style.setProperty('--ch-ratio', String(ratio))
  return ratio
}
