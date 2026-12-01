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

describe('reply', () => {
  it("reads a turn's whole reply while it is the last the session ended, and nothing of another's", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      answer({ schema: 'tmag/v2', session: { id: 's1' }, turn: 'p2', text: 'the whole reply' }),
    )
    vi.stubGlobal('fetch', fetch)
    const c = new Computer({ name: '', credential }, hooks)
    await expect(c.reply('s1', 'p2')).resolves.toBe('the whole reply')
    expect(fetch).toHaveBeenLastCalledWith('/v2/read?target=s1&last=1', expect.anything())
    // A turn that ended since, or one tmag names no turn of, is not this one.
    await expect(c.reply('s1', 'p1')).resolves.toBeUndefined()
    await expect(c.reply('s1', '')).resolves.toBeUndefined()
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

describe('what the person writes', () => {
  it('keeps a draft written before the computer said which instance it is', () => {
    const c = new Computer({ name: '', credential }, hooks)
    const box = c.draftOf('s1')
    box.value = 'typed while it was asked'
    c.learn({ version: '0.9.0', instance: 'i1', operations: ['list', 'send'] })
    expect(c.draftOf('s1').value).toBe('typed while it was asked')
    // What is typed into the box the screen still holds, as it answers, is
    // the instance's too.
    box.value = 'typed as it answered'
    expect(c.draftOf('s1').value).toBe('typed as it answered')
    expect(sessionStorage.getItem('tmag.draft.i:i1/s1')).toBe('typed as it answered')
    expect(sessionStorage.getItem('tmag.draft.a:/s1')).toBeNull()
    // A draft written for one instance is not another's.
    c.learn({ version: '0.9.0', instance: 'i2', operations: ['list', 'send'] })
    expect(c.draftOf('s1').value).toBe('')
  })
})

describe('the watch', () => {
  afterEach(() => vi.useRealTimers())

  it('is heard as of what it last delivered, however often it tried again since', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    // What the person saw is kept in the browser's storage.
    const kept = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => kept.set(k, v),
      removeItem: (k: string) => kept.delete(k),
    })
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined
    let watches = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (input) => {
        if (new URL(String(input), 'http://page').pathname === '/v2/info')
          return answer({ schema: 'tmag/v2', version: '0.9.0', instance: 'i1', operations: ['list', 'watch'] })
        if (watches++) throw new TypeError('Failed to fetch')
        const snapshot = 'id: 1\nevent: doc\ndata: {"type":"snapshot","seq":1,"sessions":[],"panes":[]}\n\n'
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            stream = c
            c.enqueue(new TextEncoder().encode(snapshot))
          },
        })
        return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
      }),
    )
    const c = new Computer({ name: '', credential }, hooks)
    void c.connect()
    await vi.waitFor(() => expect(c.live.value).toBe(true))
    // It delivered no later than the page saw it deliver.
    const delivered = Date.now()
    await vi.advanceTimersByTimeAsync(4_000)
    stream?.error(new Error('the network went away'))
    await vi.waitFor(() => expect(c.live.value).toBe(false))
    const heard = c.heard.value
    expect(heard).toBeGreaterThan(0)
    expect(heard).toBeLessThanOrEqual(delivered)
    // It tries again, and nothing answers.
    await vi.advanceTimersByTimeAsync(20_000)
    expect(watches).toBeGreaterThan(2)
    expect(c.heard.value).toBe(heard)
    c.forget()
  })

  it('does not answer once a stream ends without failing, or falls quiet, until another delivers', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
    const streams: ReadableStreamDefaultController<Uint8Array>[] = []
    // The computer answers what it is, and a watch as the test says: a
    // stream it holds, or none, which waits until the page gives up on it.
    let answering = true
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (input, init) => {
        if (new URL(String(input), 'http://page').pathname === '/v2/info')
          return answer({ schema: 'tmag/v2', version: '0.9.0', instance: 'i1', operations: ['list', 'watch'] })
        if (!answering)
          return new Promise<Response>((_, reject) =>
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
          )
        const snapshot = 'id: 1\nevent: doc\ndata: {"type":"snapshot","seq":1,"sessions":[],"panes":[]}\n\n'
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            streams.push(c)
            c.enqueue(new TextEncoder().encode(snapshot))
            init?.signal?.addEventListener('abort', () => c.error(init.signal?.reason))
          },
        })
        return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
      }),
    )
    const c = new Computer({ name: '', credential }, hooks)
    void c.connect()
    await vi.waitFor(() => expect(c.live.value).toBe(true))
    // A proxy ends the stream, and the next one waits.
    answering = false
    streams[0]?.close()
    await vi.waitFor(() => expect(c.live.value).toBe(false))
    expect(c.problem.value).toMatchObject({ status: 0, code: 'network' })
    // The next delivers, then falls quiet.
    answering = true
    await vi.advanceTimersByTimeAsync(15_000)
    await vi.waitFor(() => expect(c.live.value).toBe(true))
    expect(c.problem.value).toBeNull()
    answering = false
    await vi.advanceTimersByTimeAsync(50_000)
    expect(c.live.value).toBe(false)
    expect(c.problem.value).toMatchObject({ status: 0, code: 'network' })
    c.forget()
  })
})
