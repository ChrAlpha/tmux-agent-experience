import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The page is drawn in one set of tokens (tokens.css): its surfaces are
// solid, and its type comes in the sizes the tokens name, which follow the
// density, or in a share of what it stands in, as prose sizes its code.

const sheets = readdirSync('src', { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.css'))
  .map((f) => f.replaceAll('\\', '/'))
  .sort()

const bare = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')
const read = (f: string) => bare(readFileSync(join('src', f), 'utf8'))

// The values a property is given in a style sheet, longhands apart.
const values = (css: string, property: string) =>
  [...css.matchAll(new RegExp(`(?:^|[;{\\s])${property}\\s*:\\s*([^;{}]+)`, 'g'))].map((m) => (m[1] as string).trim())

/** The sizes of type the tokens name. */
const named = new Set([...read('styles/tokens.css').matchAll(/(--t-[a-z]+)\s*:/g)].map((m) => m[1] as string))

/** Type a terminal's cells size: the probe that measures a column of the mono face, and a screen fitted to its stage. */
const cells: Record<string, string[]> = { 'ui/screen/screen.css': ['100px', 'var(--ink-fs)'] }

/** The size a `font` names, before its line height and its family; none in a keyword. */
const sizeOf = (font: string) =>
  font
    .replace(/\s*\/[\s\S]*$/, '')
    .match(/[\w-]+\([^)]*\)|[^\s,]+/g)
    ?.find((w) => /^(calc|clamp|min|max)\(|^[\d.]+[a-z%]+$|^var\(--(?!w-|font-)/.test(w))

// unnamed lists the sizes a style sheet gives type that are neither a
// token's nor relative to the type around it.
function unnamed(css: string): string[] {
  const sizes = [
    ...values(css, 'font-size'),
    ...values(css, 'font').flatMap((v) => sizeOf(v) ?? (v === 'inherit' ? [] : [v])),
  ]
  return sizes.filter((v) => {
    const token = v.match(/^var\((--[\w-]+)\)$/)?.[1]
    return token ? !named.has(token) : !/^([\d.]+(em|%)|inherit)$/.test(v)
  })
}

const filters = /(?:-webkit-)?backdrop-filter/g
const gone = /--(?:glass-[\w-]*|accent-fill[\w-]*|on-accent|seg-thumb|shadow-island|focus(?:-tint)?|demand-tint)/g

describe("the page's tokens", () => {
  it('are read from the sheets there are', () => {
    expect(sheets.length).toBeGreaterThan(5)
    expect(named.size).toBeGreaterThan(5)
  })

  describe.each(sheets)('%s', (f) => {
    const css = read(f)
    it('draws its surfaces solid', () => {
      expect(css.match(filters) ?? []).toEqual([])
    })
    it('names no token of the glass the page no longer has', () => {
      expect(css.match(gone) ?? []).toEqual([])
    })
    it('sizes its type by the tokens', () => {
      expect(unnamed(css).filter((v) => !cells[f]?.includes(v))).toEqual([])
    })
  })

  it('finds a size that is no token, in a font too, and behind a name of its own', () => {
    expect(unnamed('.a { font-size: 12px } .b { font: 500 11px / 1 var(--font-mono) }')).toEqual(['12px', '11px'])
    expect(unnamed('.a { font: 13px var(--font-mono) } .b { font: 1rem sans-serif }')).toEqual(['13px', '1rem'])
    expect(unnamed('.a { --fs: 12px; font-size: var(--fs) } .b { font: var(--fs) / 1 serif }')).toEqual([
      'var(--fs)',
      'var(--fs)',
    ])
    expect(unnamed('.a { font-size: clamp(10px, 2cqi, 13px) } .b { font-size: var(--t-nothing) }')).toEqual([
      'clamp(10px, 2cqi, 13px)',
      'var(--t-nothing)',
    ])
  })

  it('takes the tokens, what follows the type around it, and a line height in pixels', () => {
    expect(
      unnamed(
        '.a { font-size: var(--t-ui) } .b { font-size: 0.95em } .c { font: inherit } .d { font: var(--w-medium) var(--t-meta) / 20px var(--font-mono) }',
      ),
    ).toEqual([])
  })
})
