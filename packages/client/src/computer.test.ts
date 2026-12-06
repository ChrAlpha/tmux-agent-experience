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

// A turn tmag cut is read whole by its id, where tmag reads one so; a tmag
// of 0.8.0 or before refuses as asked wrongly, and is asked no more until
// it says what it is again, as it may have been updated meanwhile.
describe('wholeTurn', () => {
  const usage = {
    schema: 'tmag/v2',
    error: { code: 'usage', message: 'read needs last=1, lines=1..2000 or turns=1..20' },
  }

  it('reads one turn whole by its id', async () => {
    const turn = { id: 'p1', prompts: [{ text: 'say it' }], reply: 'x'.repeat(20_000) }
    const fetch = vi.fn<typeof globalThis.fetch>(async () => answer({ schema: 'tmag/v2', turns: [turn] }))
    vi.stubGlobal('fetch', fetch)
    const c = new Computer({ name: 'two', credential }, hooks)
    await expect(c.wholeTurn('s1', 'p1')).resolves.toEqual(turn)
    expect(fetch).toHaveBeenLastCalledWith('/two/v2/read?target=s1&turn=p1', expect.anything())
    expect(c.wholes.value).toBe(true)
  })

  it('asks a tmag that refused as asked wrongly no more, until it says what it is again', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => answer(usage, 400))
    vi.stubGlobal('fetch', fetch)
    const c = new Computer({ name: '', credential }, hooks)
    await expect(c.wholeTurn('s1', 'p1')).resolves.toBeUndefined()
    expect(c.wholes.value).toBe(false)
    await expect(c.wholeTurn('s1', 'p2')).resolves.toBeUndefined()
    expect(fetch).toHaveBeenCalledTimes(1)
    c.learn({ version: '0.8.0', instance: 'i1', operations: ['read'] })
    expect(c.wholes.value).toBe(true)
    await expect(c.wholeTurn('s1', 'p2')).resolves.toBeUndefined()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('fails as tmag says for a turn it no longer has, and keeps asking', async () => {
    const gone = { schema: 'tmag/v2', error: { code: 'not_found', message: 'no turn p0 among the last 20' } }
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async () => answer(gone, 404)),
    )
    const c = new Computer({ name: '', credential }, hooks)
    await expect(c.wholeTurn('s1', 'p0')).rejects.toMatchObject({ code: 'not_found' })
    expect(c.wholes.value).toBe(true)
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

// What a computer's sessions run is read apart from the watch, while one
// of them works and the watch delivers: a read a beat after the last one
// ended, never two at once.
describe('pulse', () => {
  const working = { id: 'w', agent: 'claude', state: 'working', turn: 't1', capabilities: [] }
  const frame = (id: number, doc: unknown) => `id: ${id}\nevent: doc\ndata: ${JSON.stringify(doc)}\n\n`
  const runs = (at: string) => ({
    schema: 'tmag/v2',
    seq: 1,
    at,
    sessions: [{ ...working, calls: [{ tool: 'Bash', since: '2026-12-03T10:00:00Z' }], title: 'Fixing the parser' }],
    panes: [],
  })

  // computer serves a watch whose stream the test holds, and holds each
  // read of what its sessions run until the test answers it.
  function computer() {
    vi.useFakeTimers({ now: 1_000_000 })
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined
    const reads: ((r: Response) => void)[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (input) => {
        const url = new URL(String(input), 'http://page')
        if (url.pathname === '/v2/info')
          return answer({ schema: 'tmag/v2', version: '0.9.0', instance: 'i1', operations: ['list', 'watch'] })
        if (url.pathname === '/v2/list') {
          expect(url.searchParams.get('calls')).toBe('1')
          return new Promise<Response>((go) => reads.push(go))
        }
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            stream = c
            c.enqueue(new TextEncoder().encode(frame(1, { type: 'snapshot', seq: 1, sessions: [working], panes: [] })))
          },
        })
        return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
      }),
    )
    const c = new Computer({ name: '', credential }, hooks)
    void c.connect()
    const report = (id: number, doc: unknown) => stream?.enqueue(new TextEncoder().encode(frame(id, doc)))
    return { c, reads, report }
  }

  it('reads while a session works, a beat after the last read ended, one at a time', async () => {
    const { c, reads, report } = computer()
    await vi.waitFor(() => expect(reads).toHaveLength(1))
    // The read on its way holds off the next, however long it takes.
    await vi.advanceTimersByTimeAsync(40_000)
    expect(reads).toHaveLength(1)
    reads[0]?.(answer(runs('2026-12-03T10:05:00Z')))
    await vi.waitFor(() => expect(c.pulse.value.value?.runs.get('claude/w')?.title).toBe('Fixing the parser'))
    expect(c.pulse.value.value?.at).toBe(Date.parse('2026-12-03T10:05:00Z'))
    await vi.advanceTimersByTimeAsync(14_000)
    expect(reads).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(reads).toHaveLength(2)
    // Once nothing works, the read on its way is the last.
    report(2, {
      type: 'event',
      event: {
        seq: 2,
        time: '2026-12-03T10:06:00Z',
        agent: 'claude',
        session: 'w',
        event: 'Stop',
        state: 'idle',
        turn: 't1',
      },
    })
    await vi.waitFor(() => expect(c.view.value.sessions.get('claude/w')?.state).toBe('idle'))
    reads[1]?.(answer(runs('2026-12-03T10:06:00Z')))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reads).toHaveLength(2)
    // A session that works again is read at once, the last read a beat old.
    report(3, {
      type: 'event',
      event: {
        seq: 3,
        time: '2026-12-03T10:07:00Z',
        agent: 'claude',
        session: 'w',
        event: 'UserPromptSubmit',
        state: 'working',
        turn: 't2',
      },
    })
    await vi.waitFor(() => expect(reads).toHaveLength(3))
    c.forget()
  })

  it('keeps what it read when a read fails', async () => {
    const { c, reads } = computer()
    await vi.waitFor(() => expect(reads).toHaveLength(1))
    reads[0]?.(answer(runs('2026-12-03T10:05:00Z')))
    await vi.waitFor(() => expect(c.pulse.value.value).toBeDefined())
    await vi.advanceTimersByTimeAsync(15_000)
    reads[1]?.(new Response('', { status: 502 }))
    await vi.waitFor(() => expect(c.pulse.value.error).toBeDefined())
    expect(c.pulse.value.value?.runs.get('claude/w')?.calls).toHaveLength(1)
    c.forget()
  })

  it('reads no more from a tmag that does not say what they run, until it says what it is again', async () => {
    const { c, reads } = computer()
    await vi.waitFor(() => expect(reads).toHaveLength(1))
    // A tmag of before answers a list, without what the sessions run.
    reads[0]?.(answer({ schema: 'tmag/v2', seq: 1, sessions: [working], panes: [] }))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reads).toHaveLength(1)
    expect(c.pulse.value).toEqual({})
    // It says what it is again, as a watch that starts anew asks it, and is
    // read again at once, its session working all along.
    c.learn({ version: '0.9.0', instance: 'i1', operations: ['list', 'watch'] })
    await vi.waitFor(() => expect(reads).toHaveLength(2))
    c.forget()
  })
})

// What a place agents left holds is read once each time tmag names a later
// time an agent ran there.
describe('left', () => {
  it('reads what a place changed once for each time a session last ran there', async () => {
    const asked: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (input) => {
        asked.push(new URL(String(input), 'http://page').search)
        return answer({ schema: 'tmag/v2', ...changes('main', ['a.go']) })
      }),
    )
    const c = new Computer({ name: '', credential }, hooks)
    c.loadLeft('/r/.worktrees/a', '2026-12-03T10:00:00Z')
    await vi.waitFor(() => expect(c.leftOf('/r/.worktrees/a').value.value?.changes.files).toHaveLength(1))
    expect(c.leftOf('/r/.worktrees/a').value.value?.at).toBe('2026-12-03T10:00:00Z')
    c.loadLeft('/r/.worktrees/a', '2026-12-03T10:00:00Z')
    c.loadLeft('/r/.worktrees/a', '2026-12-03T11:00:00Z')
    await vi.waitFor(() => expect(asked).toHaveLength(2))
    expect(asked).toEqual(['?dir=%2Fr%2F.worktrees%2Fa', '?dir=%2Fr%2F.worktrees%2Fa'])
  })

  it('names a read asked for while another ran by the time asked last', async () => {
    const { release } = held()
    const c = new Computer({ name: '', credential }, hooks)
    c.loadLeft('/r', 'at1')
    c.loadLeft('/r', 'at2')
    await release(null, { schema: 'tmag/v2', ...changes('main', ['a.go']) })
    await release(null, { schema: 'tmag/v2', ...changes('main', ['a.go', 'b.go']) })
    await vi.waitFor(() => expect(c.leftOf('/r').value.value?.changes.files).toHaveLength(2))
    expect(c.leftOf('/r').value.value?.at).toBe('at2')
  })

  it('reads again a place whose read failed, but not one a tmag of before refused', async () => {
    vi.useRealTimers()
    let status = 502
    const asked = vi.fn(async () =>
      answer({ schema: 'tmag/v2', error: { code: 'usage', message: 'target is required' } }, status),
    )
    vi.stubGlobal('fetch', asked)
    const c = new Computer({ name: '', credential }, hooks)
    c.loadLeft('/r', 'at1')
    await vi.waitFor(() => expect(c.leftOf('/r').value.error).toBeDefined())
    status = 400
    c.loadLeft('/r', 'at1')
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(c.leftOf('/r').value.error).toMatchObject({ status: 400 }))
    c.loadLeft('/r', 'at1')
    await new Promise((r) => setTimeout(r, 50))
    expect(asked).toHaveBeenCalledTimes(2)
  })
})
