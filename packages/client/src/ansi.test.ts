import { describe, expect, it } from 'vitest'
import { columns, runs } from './ansi'

// What a pane shows, as capture-pane -e prints it: the text, in runs that
// share a style, and nothing an escape could make of it.
describe('runs', () => {
  it('reads colours, attributes and their resets', () => {
    const [line] = runs('\x1b[1;31mred\x1b[0m plain \x1b[38;5;208morange\x1b[39m \x1b[48;2;1;2;255;7mblue\x1b[0m')
    expect(line).toEqual([
      { text: 'red', style: { bold: true, fg: 1 } },
      { text: ' plain ', style: {} },
      { text: 'orange', style: { fg: 208 } },
      { text: ' ', style: {} },
      { text: 'blue', style: { bg: '#0102ff', reverse: true } },
    ])
  })
  it('carries a style to the next line, as a terminal does', () => {
    expect(runs('\x1b[7m❯ 1. Yes\n  2. No\x1b[27m end')).toEqual([
      [{ text: '❯ 1. Yes', style: { reverse: true } }],
      [
        { text: '  2. No', style: { reverse: true } },
        { text: ' end', style: {} },
      ],
    ])
  })
  it('drops every other escape and control character', () => {
    expect(runs('a\x1b]8;;https://x.example\x07link\x1b]8;;\x07\x1b[2Kb\x1b(B\x07c\x1b[?25l')).toEqual([
      [{ text: 'alinkbc', style: {} }],
    ])
    expect(runs('<img src=x onerror=alert(1)>')).toEqual([[{ text: '<img src=x onerror=alert(1)>', style: {} }]])
  })
  it('stops at a colour it cannot read', () => {
    expect(runs('\x1b[38;5mx')).toEqual([[{ text: 'x', style: {} }]])
    // What came before it stays; nothing after it is read.
    for (const p of ['48;2;1;2', '38;5;', '38;2;1;2;', '58;5;', '58;2;1;2;', '38;5:1;3'])
      expect(runs(`\x1b[31m\x1b[1;${p}mx`)).toEqual([[{ text: 'x', style: { fg: 1, bold: true } }]])
  })
  it('reads an empty parameter as 0', () => {
    expect(runs('\x1b[1mx\x1b[;3my\x1b[1;;4mz\x1b[mw')).toEqual([
      [
        { text: 'x', style: { bold: true } },
        { text: 'y', style: { italic: true } },
        { text: 'z', style: { underline: true } },
        { text: 'w', style: {} },
      ],
    ])
  })
  it('reads a strikethrough and its end, beside an underline', () => {
    const [line] = runs('\x1b[9mstruck\x1b[29m plain \x1b[4;9mboth\x1b[24m struck\x1b[0m plain')
    expect(line).toEqual([
      { text: 'struck', style: { strikethrough: true } },
      { text: ' plain ', style: {} },
      { text: 'both', style: { underline: true, strikethrough: true } },
      { text: ' struck', style: { strikethrough: true } },
      { text: ' plain', style: {} },
    ])
    expect(runs('\x1b[4:3;9mx')).toEqual([[{ text: 'x', style: { underline: true, strikethrough: true } }]])
  })
  it('reads an underline in any of its styles as one underline, and 4:0 as its end alone', () => {
    for (const n of [1, 2, 3, 4, 5])
      expect(runs(`\x1b[4:${n}mx`)).toEqual([[{ text: 'x', style: { underline: true } }]])
    expect(runs('\x1b[1;4:3mcurly\x1b[4:0m bold')).toEqual([
      [
        { text: 'curly', style: { bold: true, underline: true } },
        { text: ' bold', style: { bold: true } },
      ],
    ])
    expect(runs('\x1b[4m\x1b[4:;3mx')).toEqual([[{ text: 'x', style: { underline: true, italic: true } }]])
  })
  it('reads colours whose arguments are subparameters, with a colour space or without', () => {
    const [line] = runs(
      '\x1b[38:5:208ma\x1b[48:5:17mb\x1b[0;38:2:255:128:0mc\x1b[38:2::1:2:3;48:2::10:20:30md\x1b[38:2:0:4:5:6me',
    )
    expect(line).toEqual([
      { text: 'a', style: { fg: 208 } },
      { text: 'b', style: { fg: 208, bg: 17 } },
      { text: 'c', style: { fg: '#ff8000' } },
      { text: 'd', style: { fg: '#010203', bg: '#0a141e' } },
      { text: 'e', style: { fg: '#040506', bg: '#0a141e' } },
    ])
    expect(runs('\x1b[38:5:999;48:2::300:0:256mx')).toEqual([[{ text: 'x', style: { fg: 255, bg: '#ff00ff' } }]])
  })
  it("reads past an underline's colour in either form, and its end", () => {
    expect(runs('\x1b[58:2::255:0:0;1mx')).toEqual([[{ text: 'x', style: { bold: true } }]])
    expect(runs('\x1b[4;58:5:196;3mx')).toEqual([[{ text: 'x', style: { underline: true, italic: true } }]])
    expect(runs('\x1b[58;5;196;7mx')).toEqual([[{ text: 'x', style: { reverse: true } }]])
    expect(runs('\x1b[4m\x1b[58;2;255;0;0mx\x1b[59;9my')).toEqual([
      [
        { text: 'x', style: { underline: true } },
        { text: 'y', style: { underline: true, strikethrough: true } },
      ],
    ])
  })
  it('passes over a parameter whose subparameters it cannot read, and reads the rest', () => {
    for (const p of [
      '1:2',
      '38:2:1:2',
      '38:5',
      '38:5:',
      '48:5:',
      '38:2::1:2:',
      '38:2:1::3',
      '4:3:9',
      '4:99',
      ':5',
      '22:1',
    ])
      expect(runs(`\x1b[3;31m\x1b[${p};9mx`)).toEqual([
        [{ text: 'x', style: { italic: true, fg: 1, strikethrough: true } }],
      ])
  })
  it('reads what tmux prints of styled underlines, their colours and strikethrough', () => {
    // capture-pane -e as tmux 3.8 prints `\e[4:3;58:2::255:0:0;9m`, then
    // `\e[4;58:5:196m` and `\e[59m`, then `\e[38:2::255:128:0m`.
    expect(
      runs(
        '\x1b[9;4:3m\x1b[58;2;255;0;0mall\n\x1b[0m\x1b[4m\x1b[58;5;196mx\x1b[0;4my\n\x1b[0m\x1b[38;2;255;128;0mtc\x1b[39m',
      ),
    ).toEqual([
      [{ text: 'all', style: { strikethrough: true, underline: true } }],
      [
        { text: 'x', style: { underline: true } },
        { text: 'y', style: { underline: true } },
      ],
      [{ text: 'tc', style: { fg: '#ff8000' } }],
    ])
  })
})

// How many columns a terminal gives text, as a screen without its width is
// fitted by its longest line.
describe('columns', () => {
  it('gives a column to each character a terminal draws narrow', () => {
    expect(columns('')).toBe(0)
    expect(columns('ready > ls -l')).toBe(13)
    expect(columns('café ─│╭ ❯ λ')).toBe(12)
  })
  it('gives two to what East Asian scripts and emoji draw wide', () => {
    expect(columns('中文')).toBe(4)
    expect(columns('日本語のテキスト')).toBe(16)
    expect(columns('한국어')).toBe(6)
    expect(columns('ＡＢ')).toBe(4)
    expect(columns('a😀b')).toBe(4)
    expect(columns('\u{20000}')).toBe(2)
  })
  it('gives none to combining marks and format characters', () => {
    expect(columns('e\u0301')).toBe(1)
    // Those of East Asian scripts too, which lie among what they draw wide.
    expect(columns('か\u3099')).toBe(2)
    expect(columns('一\u302a')).toBe(2)
    expect(columns('a\u200bb')).toBe(2)
    expect(columns('👩\u200d💻')).toBe(4)
    expect(columns('✔\ufe0f')).toBe(1)
  })
})
