import { afterEach, describe, expect, it, vi } from 'vitest'
import { Computer, type Hooks } from './computer'
import type { ChangesDoc } from './contract'

afterEach(() => vi.unstubAllGlobals())

const hooks: Hooks = { saved: () => {}, lost: () => {}, identified: () => {} }
const credential = { id: 'c1', label: 'phone', token: 't' }

// changes is what tmag answers for changes since base.
const changes = (base: string, files: string[]): ChangesDoc => ({
  changes: {
    dir: '/w',
    top: '/w',
    base: { ref: base, commit: base === 'HEAD' ? 'b'.repeat(40) : 'a'.repeat(40), commits: [] },
    files: files.map((path) => ({ path, status: ' M', since: 'M' })),
  },
})

const answer = (doc: unknown, status = 200) =>
  new Response(JSON.stringify(doc), { status, headers: { 'Content-Type': 'application/json' } })

describe('changes', () => {
  it('shows a base the person named, though a read that began with the one before ends after it', async () => {
    let release: (r: Response) => void = () => {}
    const held = new Promise<Response>((r) => {
      release = r
    })
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const base = new URL(String(input), 'http://page').searchParams.get('base')
      return base === 'main' ? held : answer(changes('HEAD', ['b.go']))
    })
    vi.stubGlobal('fetch', fetch)
    const c = new Computer({ name: '', credential }, hooks)
    c.loadChanges('s1')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    await c.compare('s1', 'HEAD')
    expect(c.changesOf('s1').value.value?.base?.ref).toBe('HEAD')
    release(answer(changes('main', ['a.go', 'b.go'])))
    await held
    await new Promise((r) => setTimeout(r, 0))
    expect(c.changesOf('s1').value.value?.base?.ref).toBe('HEAD')
    expect(c.changesOf('s1').value.value?.files.map((f) => f.path)).toEqual(['b.go'])
  })

  it('tries main, then master, then HEAD, and keeps the first that names a commit', async () => {
    const asked: (string | null)[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (input) => {
        const base = new URL(String(input), 'http://page').searchParams.get('base')
        asked.push(base)
        return base === 'master'
          ? answer(changes('master', ['a.go']))
          : answer({ schema: 'tmag/v2', error: { code: 'no_base', message: 'no base' } }, 422)
      }),
    )
    const c = new Computer({ name: '', credential }, hooks)
    c.loadChanges('s1')
    await vi.waitFor(() => expect(c.changesOf('s1').value.value?.base?.ref).toBe('master'))
    c.loadChanges('s1')
    await vi.waitFor(() => expect(asked).toEqual(['main', 'master', 'master']))
  })
})

describe('revoke', () => {
  it('takes only a receipt for the credential it revoked, and calls anything else an unknown outcome', async () => {
    for (const [doc, code] of [
      [{ schema: 'tmag/http/v2', revoked: 'c2', paired: ['c3'] }, ''],
      [{ schema: 'tmag/http/v2', revoked: 'c2' }, 'receipt'],
      [{ schema: 'tmag/http/v2', revoked: 'c9', paired: [] }, 'receipt'],
      ['not json', 'receipt'],
    ] as const) {
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof globalThis.fetch>(async () =>
          typeof doc === 'string' ? new Response(doc, { status: 200 }) : answer(doc),
        ),
      )
      const c = new Computer({ name: '', credential }, hooks)
      const got = await c.revoke('c2').then(
        (r) => ({ code: '', r }),
        (e) => ({ code: (e as { code: string }).code, r: undefined }),
      )
      expect(got.code).toBe(code)
      if (!code) expect(got.r?.paired).toEqual(['c3'])
    }
  })
})
