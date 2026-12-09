import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// unguarded lists the rules of a style sheet whose selector names :hover
// outside an @media (hover: hover) block, by their selectors.
function unguarded(css: string): string[] {
  const found: string[] = []
  const open: string[] = []
  let prelude = ''
  for (const ch of css.replace(/\/\*[\s\S]*?\*\//g, '')) {
    if (ch === '{') {
      const p = prelude.trim().replace(/\s+/g, ' ')
      if (p.includes(':hover') && !open.some((o) => /^@media\b.*\(hover: hover\)/.test(o))) found.push(p)
      open.push(p)
      prelude = ''
    } else if (ch === '}') {
      open.pop()
      prelude = ''
    } else if (ch === ';') prelude = ''
    else prelude += ch
  }
  return found
}

describe('the page under a finger', () => {
  // A phone keeps :hover on what a tap leaves in place, a button or a key,
  // until the next tap elsewhere: hover shows only where a pointer hovers.
  it('styles :hover only where the pointer can hover', () => {
    const sheets = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css'))
    expect(sheets.length).toBeGreaterThan(5)
    const found = sheets.flatMap((f) => unguarded(readFileSync(join('src', f), 'utf8')).map((s) => `${f}: ${s}`))
    expect(found).toEqual([])
  })

  it('finds a :hover outside its block, and none inside', () => {
    expect(unguarded('.a:hover { color: red } @media (hover: hover) { .b:hover { color: red } }')).toEqual(['.a:hover'])
    expect(unguarded('@layer views { @media (hover: hover) { .a, .b:hover:not(:disabled) { color: red } } }')).toEqual(
      [],
    )
    expect(unguarded('@media (width > 1px) { .a:hover { color: red } }')).toEqual(['.a:hover'])
  })
})
