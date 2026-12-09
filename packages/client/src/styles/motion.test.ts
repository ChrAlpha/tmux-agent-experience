import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The page moves little, and the same way everywhere (tokens.css says
// what moves): the kit and the shell keep the few keyframes there are, one
// name each, as every style sheet's keyframes share one name space and the
// later of two of one name plays for both; and what changes moves by
// transitions that paint, never by ones that lay the page out again under
// what the person reads, but for a disclosure's fold and the list's column
// beside a stage.

const sheets = readdirSync('src', { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.css'))
  .map((f) => f.replaceAll('\\', '/'))
  .sort()

const read = (f: string) => readFileSync(join('src', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const keeps = (f: string) => /^(styles|ui\/kit|ui\/shell)\//.test(f)

const keyframes = (css: string) => [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1] as string)

// The values a property is given in a style sheet, longhands apart.
const values = (css: string, property: string) =>
  [...css.matchAll(new RegExp(`(?:^|[;{\\s])${property}\\s*:\\s*([^;{}]+)`, 'g'))].map((m) => (m[1] as string).trim())

// A list's items, split at its commas but not at those in parentheses.
function items(value: string): string[] {
  const all: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < value.length; i++) {
    const c = value[i]
    if (c === '(') depth++
    else if (c === ')') depth--
    else if (c === ',' && depth === 0) {
      all.push(value.slice(from, i).trim())
      from = i + 1
    }
  }
  all.push(value.slice(from).trim())
  return all
}

const words = (item: string) => item.match(/[\w-]+\([^)]*\)|[^\s]+/g) ?? []
const time = /^-?[\d.]+m?s$/
const easing = /^(ease|ease-in|ease-out|ease-in-out|linear|step-start|step-end)$|^(cubic-bezier|steps|linear|var)\(/

const animationKeywords = new Set([
  'infinite',
  'normal',
  'reverse',
  'alternate',
  'alternate-reverse',
  'none',
  'forwards',
  'backwards',
  'both',
  'running',
  'paused',
])

/** The keyframes an `animation` or `animation-name` names. */
const animated = (css: string) => [
  ...values(css, 'animation').flatMap((v) =>
    items(v).flatMap((i) =>
      words(i).filter((w) => !time.test(w) && !easing.test(w) && !animationKeywords.has(w) && !/^[\d.]+$/.test(w)),
    ),
  ),
  ...values(css, 'animation-name').flatMap((v) => items(v).filter((w) => w !== 'none')),
]

/** What paints alone: what a transition may move anywhere. */
const paints = new Set([
  'color',
  'background-color',
  'border-color',
  'outline-color',
  'text-decoration-color',
  'fill',
  'stroke',
  'background',
  'border-radius',
  'outline',
  'box-shadow',
  'opacity',
  'transform',
  'translate',
  'scale',
  'rotate',
  'filter',
  'visibility',
  'display',
  'clip-path',
])

/** The one property of layout a style sheet may move, and why: a fold the person opens, the list's column beside a stage. */
const lays: Record<string, string> = {
  'ui/kit/kit.css': 'grid-template-rows',
  'ui/shell/shell.css': 'grid-template-columns',
}

/** What a style sheet's transitions move. */
const transitioned = (css: string) => [
  ...values(css, 'transition').flatMap((v) =>
    v === 'none'
      ? []
      : items(v).map(
          (i) =>
            words(i).find((w) => !time.test(w) && !easing.test(w) && w !== 'allow-discrete' && w !== 'normal') ?? 'all',
        ),
  ),
  ...values(css, 'transition-property').flatMap((v) => items(v)),
]

const named = sheets.flatMap((f) => keyframes(read(f)))

describe("the page's motion", () => {
  it('names each keyframes once across the style sheets', () => {
    expect(named.length).toBeGreaterThan(5)
    expect(named.filter((n, i) => named.indexOf(n) !== i)).toEqual([])
  })

  describe.each(sheets)('%s', (f) => {
    const css = read(f)
    it('keeps its keyframes in the kit or the shell', () => {
      if (!keeps(f)) expect(keyframes(css)).toEqual([])
    })
    it('plays only keyframes there are', () => {
      expect(animated(css).filter((n) => !named.includes(n))).toEqual([])
    })
    it('moves by transitions only what paints', () => {
      expect(transitioned(css).filter((p) => !paints.has(p) && p !== lays[f])).toEqual([])
    })
  })
})
