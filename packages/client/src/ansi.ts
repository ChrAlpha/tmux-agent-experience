// A terminal's lines with their SGR escapes, as `read --lines --json` gives
// them in `ansi`, read into runs of text that share a style. Every other
// escape a capture may hold is dropped; the text stays text. And how many
// of a terminal's columns text takes.

/** How a run of text looks: tmux's colours by number, or by RGB. */
export interface Style {
  fg?: Colour
  bg?: Colour
  bold?: boolean
  dim?: boolean
  italic?: boolean
  underline?: boolean
  strikethrough?: boolean
  reverse?: boolean
}

/** One of the 256 colours, or a true colour as #rrggbb. */
export type Colour = number | string

export interface Run {
  text: string
  style: Style
}

const hex = (n: number) => Math.min(255, n).toString(16).padStart(2, '0')

// colour reads the arguments of an extended colour, after its 38, 48 or 58:
// 5 and one of the 256, or 2 and its red, green and blue, none of them empty.
function colour([mode, ...args]: (number | undefined)[]): Colour | undefined {
  const given = args.filter((a) => a !== undefined)
  if (given.length < args.length) return undefined
  if (mode === 5 && given.length === 1) return Math.min(255, given[0] ?? 0)
  if (mode === 2 && given.length === 3) return `#${given.map(hex).join('')}`
  return undefined
}

// sgr applies one Select Graphic Rendition sequence's parameters to a style,
// each with the subparameters `:` joins to it (ITU T.416). Those belong to
// their parameter alone: one this does not read is passed over whole. An
// empty parameter is 0; an empty argument names nothing, so what it is an
// argument of is not read.
function sgr(style: Style, params: (number | undefined)[][]): Style {
  let s = { ...style }
  for (let i = 0; i < params.length; i++) {
    const [p = 0, ...sub] = params[i] ?? []
    if (sub.length) {
      const [kind] = sub
      // An underline in any of its styles is one underline; 0 is none.
      if (p === 4 && sub.length === 1 && kind !== undefined && kind <= 5) s.underline = kind ? true : undefined
      else if (p === 38 || p === 48) {
        // 2 may name a colour space before its red, green and blue.
        const c = colour(kind === 2 && sub.length >= 5 ? [2, ...sub.slice(2, 5)] : sub)
        if (c !== undefined) s[p === 38 ? 'fg' : 'bg'] = c
      }
    } else if (p === 0) s = {}
    else if (p === 1) s.bold = true
    else if (p === 2) s.dim = true
    else if (p === 3) s.italic = true
    else if (p === 4) s.underline = true
    else if (p === 7) s.reverse = true
    else if (p === 9) s.strikethrough = true
    else if (p === 22) s.bold = s.dim = undefined
    else if (p === 23) s.italic = undefined
    else if (p === 24) s.underline = undefined
    else if (p === 27) s.reverse = undefined
    else if (p === 29) s.strikethrough = undefined
    else if (p >= 30 && p <= 37) s.fg = p - 30
    else if (p >= 90 && p <= 97) s.fg = p - 90 + 8
    else if (p === 39) s.fg = undefined
    else if (p >= 40 && p <= 47) s.bg = p - 40
    else if (p >= 100 && p <= 107) s.bg = p - 100 + 8
    else if (p === 49) s.bg = undefined
    else if (p === 38 || p === 48 || p === 58) {
      // Its arguments follow as parameters of their own; where they are not
      // a colour, what follows them cannot be read either. An underline's
      // colour (58, and 59 that ends it) is read past: underlines take the
      // text's.
      const n = params[i + 1]?.[0] === 5 ? 2 : 4
      const args = params.slice(i + 1, i + 1 + n)
      const c = args.every((a) => a.length === 1) ? colour(args.flat()) : undefined
      if (c === undefined) break
      if (p !== 58) s[p === 38 ? 'fg' : 'bg'] = c
      i += n
    }
  }
  return Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) as Style
}

// The escapes a capture may hold: CSI sequences (SGR among them), OSC
// sequences ended by BEL or ST, character set designations, and two-character
// escapes.
// biome-ignore lint/suspicious/noControlCharactersInRegex: escapes are what it reads
const sequences = /\x1b(?:\[([0-?]*)[ -/]*([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)|[()*+].|[@-Z\\-_])/g

// runs reads lines with SGR escapes into runs of text, one array a line; a
// style carries from one line to the next, as in a terminal.
export function runs(ansi: string): Run[][] {
  const lines: Run[][] = []
  let style: Style = {}
  for (const line of ansi.split('\n')) {
    const out: Run[] = []
    let at = 0
    const push = (text: string) => {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it drops
      const clean = text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
      if (!clean) return
      const last = out[out.length - 1]
      if (last && last.style === style) last.text += clean
      else out.push({ text: clean, style })
    }
    for (const m of line.matchAll(sequences)) {
      push(line.slice(at, m.index))
      at = m.index + m[0].length
      if (m[2] === 'm' && /^[0-9;:]*$/.test(m[1] ?? ''))
        style = sgr(
          style,
          (m[1] || '0').split(';').map((p) => p.split(':').map((n) => (n === '' ? undefined : Number(n)))),
        )
    }
    push(line.slice(at))
    lines.push(out)
  }
  return lines
}

// What a terminal draws two columns wide, East Asian Wide and Fullwidth:
// Hangul's leading jamo, CJK's radicals, punctuation, kana, ideographs and
// syllables, the fullwidth forms, the ideographs of the planes past the
// first, and the emoji drawn as emoji; and what it draws in none, the
// kana's voicing marks and the ideographs' tone marks in those blocks too:
// combining marks and format characters, a joiner among them.
const wide =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u
const none = /[\p{Mn}\p{Me}\p{Cf}]/u

// columns is how many of a terminal's columns text takes, as a terminal
// draws it.
export function columns(text: string): number {
  let n = 0
  for (const ch of text) n += none.test(ch) ? 0 : wide.test(ch) ? 2 : 1
  return n
}
