import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe("the page's motion", () => {
  // Every style sheet's keyframes share one name space, whatever layer
  // declares them: of two of one name, the later layer's plays for both,
  // and a menu that closes would slide away as a page that goes back.
  it('names each keyframes once across the style sheets', () => {
    const names = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.css'))
      .flatMap((f) =>
        [
          ...readFileSync(join('src', f), 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .matchAll(/@keyframes\s+([\w-]+)/g),
        ].map((m) => m[1]),
      )
    expect(names.length).toBeGreaterThan(10)
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([])
  })
})
