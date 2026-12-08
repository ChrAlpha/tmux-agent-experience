import { describe, expect, it } from 'vitest'
import { cells, colour, linesOf } from './ink'

describe('linesOf', () => {
  it('reads a screen with escapes into styled runs, and one without as its text', () => {
    expect(linesOf('ok\nno', '\x1b[1mok\x1b[0m\nno')).toEqual([
      [{ text: 'ok', style: { bold: true } }],
      [{ text: 'no', style: {} }],
    ])
    expect(linesOf('ok\n\nno')).toEqual([[{ text: 'ok', style: {} }], [], [{ text: 'no', style: {} }]])
  })

  it('ends with the last line, not after the newline that ends it', () => {
    expect(linesOf('ready\n', 'ready\n')).toHaveLength(1)
    expect(linesOf('ready\n\n')).toHaveLength(2)
    expect(linesOf('')).toEqual([[]])
  })
})

describe('colour', () => {
  it("names the 16 by the ink's colours, the cube and the greys by xterm's rule, and a true colour as it came", () => {
    expect(colour(1)).toBe('var(--t1)')
    expect(colour(15)).toBe('var(--t15)')
    expect(colour(16)).toBe('rgb(0, 0, 0)')
    expect(colour(196)).toBe('rgb(255, 0, 0)')
    expect(colour(232)).toBe('rgb(8, 8, 8)')
    expect(colour(255)).toBe('rgb(238, 238, 238)')
    expect(colour('#ff8000')).toBe('#ff8000')
  })
})

describe('cells', () => {
  it('leaves what the mono face draws a column each as it is: ASCII, box drawing and blocks', () => {
    expect(cells('╭─ ok ─╮ █▌')).toEqual(['╭─ ok ─╮ █▌'])
  })

  it('holds every other glyph to its column, and one a terminal draws wide to two', () => {
    expect(cells('● Read ⎿ 中文')).toEqual([
      { glyph: '●', wide: false },
      ' Read ',
      { glyph: '⎿', wide: false },
      ' ',
      { glyph: '中', wide: true },
      { glyph: '文', wide: true },
    ])
  })

  it('keeps a mark a terminal draws in no column with the character before it', () => {
    expect(cells('e\u0301 \u276f\u0301')).toEqual(['e\u0301 ', { glyph: '\u276f\u0301', wide: false }])
    expect(cells('\u0301a')).toEqual(['\u0301a'])
    expect(cells('\u00e9')).toEqual([{ glyph: '\u00e9', wide: false }])
  })
})
