import { describe, expect, it } from 'vitest'
import type { Base, Changed } from '../../contract'
import { tokens } from '../../markdown'
import { hang, howOf, lang, letter, nothing, spaced, split, tag, totals } from './files'

const file = (status: string, more: Partial<Changed> = {}): Changed => ({ path: 'a.go', status, ...more })
const main = (commits = 0): Base => ({
  ref: 'main',
  commit: 'a'.repeat(40),
  commits: Array.from({ length: commits }, (_, i) => ({ id: `${i}`.repeat(40), subject: 's', at: '' })),
})

describe('letter', () => {
  it('says how a file changed since the base, = when nothing of it is left', () => {
    expect(letter(file(' M', { since: 'A' }), main())).toBe('A')
    expect(letter(file(' M', { since: '' }), main())).toBe('=')
  })
  it("says how a file changed against HEAD by git's two letters, untracked and unmerged first", () => {
    expect(letter(file('??'), undefined)).toBe('?')
    expect(letter(file('UU'), undefined)).toBe('U')
    expect(letter(file('AA'), undefined)).toBe('U')
    expect(letter(file('DD'), undefined)).toBe('U')
    expect(letter(file('A '), undefined)).toBe('A')
    expect(letter(file(' D'), undefined)).toBe('D')
    expect(letter(file(' T'), undefined)).toBe('T')
    expect(letter(file('RM'), undefined)).toBe('M')
  })
  it('reads each letter in words', () => {
    expect(howOf('A')).toEqual({ kind: 'added', word: 'new' })
    expect(howOf('T')).toEqual({ kind: 'modified', word: 'changed type' })
    expect(howOf('U').word).toBe('unmerged')
    expect(howOf('?').word).toBe('untracked')
    expect(howOf('X').word).toBe('modified')
  })
})

describe('tag', () => {
  it('says what HEAD has not committed of a file compared with a base, once HEAD made commits since', () => {
    expect(tag(file('??', { since: 'A' }), main())).toBe('untracked')
    expect(tag(file('UU', { since: 'M' }), main())).toBe('unmerged')
    expect(tag(file(' M', { since: 'M' }), main())).toBe('')
    expect(tag(file(' M', { since: 'M' }), main(1))).toBe('uncommitted')
    expect(tag(file('  ', { since: 'M' }), main(1))).toBe('')
    expect(tag(file(' M'), undefined)).toBe('')
  })
})

describe('nothing', () => {
  it('says why a patch shows no line', () => {
    expect(nothing(file(' M', { since: '' }), main())).toBe('Nothing of it differs from main now.')
    expect(nothing(file('A ', { binary: true }), undefined)).toBe('tmag shows no lines of a binary file.')
    expect(nothing(file('??'), undefined)).toBe('It is empty.')
    expect(nothing(file(' D'), undefined)).toBe('It was empty.')
    expect(nothing(file(' M'), undefined)).toBe('No line of it changed.')
  })
})

describe('totals', () => {
  it('adds the lines every file added and removed, none where tmag counted none', () => {
    expect(
      totals([file(' M', { added: 2, removed: 1 }), file('A ', { binary: true }), file(' D', { removed: 3 })]),
    ).toEqual({ added: 2, removed: 4 })
  })
})

describe('split', () => {
  it('parts a path into its directory, slash kept, and its name', () => {
    expect(split('cmd/parse/main.go')).toEqual({ dir: 'cmd/parse/', name: 'main.go' })
    expect(split('go.mod')).toEqual({ dir: '', name: 'go.mod' })
  })
})

describe('lang', () => {
  it("names a file's language by its extension, else by its name, in lower case", () => {
    expect(lang('cmd/parse/main.go')).toBe('go')
    expect(lang('web/App.TSX')).toBe('tsx')
    expect(lang('Makefile')).toBe('makefile')
    expect(lang('build/Dockerfile')).toBe('dockerfile')
    expect(lang('.github/CODEOWNERS')).toBe('codeowners')
  })
  it('colours the lines of a file the page knows the language of, and no other', () => {
    expect(tokens('export const x = 1', lang('src/a.ts')).map((r) => r.kind)).toContain('k')
    expect(tokens('# build it', lang('Makefile'))).toEqual([{ text: '# build it', kind: 'c' }])
    expect(tokens('# Notes, if any', lang('NOTES.md'))).toEqual([{ text: '# Notes, if any', kind: '' }])
    expect(tokens('if x', lang('LICENSE'))).toEqual([{ text: 'if x', kind: '' }])
  })
})

describe('spaced', () => {
  it('shows each tab as the spaces to the next of every four columns', () => {
    expect(spaced('\tx')).toBe('    x')
    expect(spaced('ab\tc')).toBe('ab  c')
    expect(spaced('\t\ty := 1 // ab\tc')).toBe('        y := 1 // ab    c')
    expect(spaced('none')).toBe('none')
  })
  it('hangs what wraps from the indentation, up to a dozen columns', () => {
    expect(hang('    x := 1')).toBe(4)
    expect(hang('x')).toBe(0)
    expect(hang(`${' '.repeat(20)}x`)).toBe(12)
  })
})
