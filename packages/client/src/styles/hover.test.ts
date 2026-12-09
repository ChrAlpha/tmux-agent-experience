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

// presses lists, of a style sheet, the selectors of its :hover rules that
// have no :active twin outside an @media (hover: hover) block: the same
// selector with :active for :hover.
function unpressed(css: string): string[] {
  const hovered: string[] = []
  const pressed = new Set<string>()
  const open: string[] = []
  let prelude = ''
  for (const ch of css.replace(/\/\*[\s\S]*?\*\//g, '')) {
    if (ch === '{') {
      const p = prelude.trim().replace(/\s+/g, ' ')
      const hovering = open.some((o) => /^@media\b.*\(hover: hover\)/.test(o))
      for (const sel of p.split(',').map((x) => x.trim())) {
        if (hovering && sel.includes(':hover')) hovered.push(sel)
        if (!hovering && sel.includes(':active')) pressed.add(sel)
      }
      open.push(p)
      prelude = ''
    } else if (ch === '}') {
      open.pop()
      prelude = ''
    } else if (ch === ';') prelude = ''
    else prelude += ch
  }
  return hovered.filter((h) => !pressed.has(h.replaceAll(':hover', ':active')))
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

  // What lights under a pointer gives way under a finger too, at once.
  it('presses whatever it hovers', () => {
    const sheets = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css'))
    const found = sheets.flatMap((f) => unpressed(readFileSync(join('src', f), 'utf8')).map((s) => `${f}: ${s}`))
    expect(found).toEqual([])
  })

  it('finds a :hover with no :active twin', () => {
    expect(unpressed('@media (hover: hover) { .a:hover, .b:hover { color: red } } .a:active { color: red }')).toEqual([
      '.b:hover',
    ])
    expect(unpressed('@media (hover: hover) { .a:hover { color: red } .a:active { color: red } }')).toEqual([
      '.a:hover',
    ])
  })

  it('finds a :hover outside its block, and none inside', () => {
    expect(unguarded('.a:hover { color: red } @media (hover: hover) { .b:hover { color: red } }')).toEqual(['.a:hover'])
    expect(unguarded('@layer views { @media (hover: hover) { .a, .b:hover:not(:disabled) { color: red } } }')).toEqual(
      [],
    )
    expect(unguarded('@media (width > 1px) { .a:hover { color: red } }')).toEqual(['.a:hover'])
  })
})
