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

// held answers each read of changes as the test says, by its base: at
// once, or when the test lets it go.
function held() {
  const waiting: { base: string | null; go: (r: Response) => void }[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(
    (input) =>
      new Promise<Response>((go) => {
        waiting.push({ base: new URL(String(input), 'http://page').searchParams.get('base'), go })
      }),
  )
  vi.stubGlobal('fetch', fetch)
  // release answers the oldest read still waiting, once it was asked.
  const release = async (base: string | null, doc: unknown, status = 200) => {
    await vi.waitFor(() => expect(waiting[0]?.base).toBe(base))
    waiting.shift()?.go(answer(doc, status))
  }
  return { release, waiting }
}

const noBase = { schema: 'tmag/v2', error: { code: 'no_base', message: 'no base: "nope" names no commit' } }

describe('changes', () => {
  it('reads with the base the person asked for last, whatever reads were on their way', async () => {
    const { release, waiting } = held()
    const c = new Computer({ name: '', credential }, hooks)
    const shown = () => c.changesOf('s1').value.value
    c.loadChanges('s1')
    c.compare('s1', 'earlier')
    c.compare('s1', 'HEAD')
    await release('main', changes('main', ['a.go', 'b.go']))
    // The read on its way when the person asked shows, then one with what they asked last.
    await release('HEAD', changes('HEAD', ['b.go']))
    await vi.waitFor(() => expect(shown()?.base?.ref).toBe('HEAD'))
    expect(c.askedOf('s1').value).toBeNull()
    expect(waiting).toEqual([])
    // A report of the session reads with it from now on.
    c.loadChanges('s1')
    await release('HEAD', changes('HEAD', ['b.go', 'c.go']))
    await vi.waitFor(() => expect(shown()?.files.map((f) => f.path)).toEqual(['b.go', 'c.go']))
  })

  it('reads once more for a report that came while the base asked for was read', async () => {
    const { release } = held()
    const c = new Computer({ name: '', credential }, hooks)
    c.compare('s1', 'HEAD')
    c.loadChanges('s1')
    await release('HEAD', changes('HEAD', ['b.go']))
    await release('HEAD', changes('HEAD', ['b.go', 'later.go']))
    await vi.waitFor(() =>
      expect(c.changesOf('s1').value.value?.files.map((f) => f.path)).toEqual(['b.go', 'later.go']),
    )
  })

  it('says why it refused a base the person asked for, and keeps the one before', async () => {
    const { release } = held()
    const c = new Computer({ name: '', credential }, hooks)
    c.loadChanges('s1')
    await release('main', changes('main', ['a.go']))
    c.compare('s1', 'nope')
    await release('nope', noBase, 422)
    await release('main', changes('main', ['a.go', 'b.go']))
    await vi.waitFor(() => expect(c.changesOf('s1').value.value?.files).toHaveLength(2))
    expect(c.changesOf('s1').value.value?.base?.ref).toBe('main')
    expect(c.askedOf('s1').value?.ref).toBe('nope')
    expect(c.askedOf('s1').value?.error?.message).toContain('"nope" names no commit')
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
