import { afterEach, describe, expect, it, vi } from 'vitest'
import { Computer, type Hooks } from './computer'
import type { ChangesDoc, InfoDoc } from './contract'
import { anchor, lines } from './patch'
import { apply, empty } from './view'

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

  it('writes what the person said as a prompt, each line numbered as its patch since the base has it now', async () => {
    let patch = '@@ -1 +1,3 @@\n package parse\n+\n+func Parse() {}\n'
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (input) => {
        const asked = new URL(String(input), 'http://page').searchParams
        if (!asked.has('file')) return answer(changes('main', ['parse.go']))
        return answer({ schema: 'tmag/v2', file: 'parse.go', patch, base: { ref: 'main', commit: 'a'.repeat(40) } })
      }),
    )
    const c = new Computer({ name: '', credential }, hooks)
    c.loadChanges('s1')
    await vi.waitFor(() => expect(c.changesOf('s1').value.value?.base?.ref).toBe('main'))
    const read = () => c.patchOf('s1', 'parse.go', 'a'.repeat(40)).value.value?.patch
    c.loadPatch('s1', 'parse.go', 'a'.repeat(40))
    await vi.waitFor(() => expect(read()).toBe(patch))
    const said = anchor(lines(patch), 3)
    if (!said) throw new Error('no anchor')
    c.commentsOf('s1').value = [{ ...said, file: 'parse.go', text: ' name it Read ', since: 'main' }]
    expect(c.review('s1')).toBe('parse.go:3: name it Read\n> func Parse() {}')
    // The agent writes a line over it: the comment goes with its line.
    patch = '@@ -1 +1,4 @@\n package parse\n+\n+// Parse parses.\n+func Parse() {}\n'
    c.loadPatch('s1', 'parse.go', 'a'.repeat(40))
    await vi.waitFor(() => expect(read()).toBe(patch))
    expect(c.review('s1')).toBe('parse.go:4: name it Read\n> func Parse() {}')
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

describe('earlier turns', () => {
  // turns are the turns from one number to another, both in, as a read gives them.
  const turns = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => ({ id: `t${from + i}`, prompts: [], reply: `answer ${from + i}` }))
  const ids = (ts: readonly { id: string }[]) => ts.map((t) => t.id)

  // transcript answers reads of a session's turns from a transcript of its
  // first `count` turns, a page of 20 before a turn as tmag reads it, and
  // gives the URLs it was asked.
  function transcript(count: { n: number }) {
    const asked: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (input) => {
        asked.push(String(input))
        const q = new URL(String(input), 'http://page').searchParams
        const before = q.get('before')
        const end = before ? Number(before.slice(1)) - 1 : count.n
        const from = Math.max(1, end - Number(q.get('turns')) + 1)
        return answer({ schema: 'tmag/v2', turns: turns(from, end), earlier: from > 1 })
      }),
    )
    return asked
  }

  it('reads 20 before the first turn shown, page after page, to the first', async () => {
    const asked = transcript({ n: 45 })
    const c = new Computer({ name: 'two', credential }, hooks)
    const shown = () => [...ids(c.earlierOf('s1').value.turns), ...ids(c.turnsOf('s1').value.value ?? [])]
    c.loadTurns('s1')
    await vi.waitFor(() => expect(shown()).toEqual(ids(turns(26, 45))))
    expect(c.earlierOf('s1').value.more).toBe(true)
    await c.loadEarlier('s1')
    expect(asked.at(-1)).toBe('/two/v2/read?target=s1&turns=20&before=t26')
    expect(shown()).toEqual(ids(turns(6, 45)))
    await c.loadEarlier('s1')
    expect(asked.at(-1)).toBe('/two/v2/read?target=s1&turns=20&before=t6')
    expect(shown()).toEqual(ids(turns(1, 45)))
    expect(c.earlierOf('s1').value.more).toBe(false)
    // At the first turn there is none to read.
    await c.loadEarlier('s1')
    expect(asked).toHaveLength(3)
  })

  it('keeps showing the turns that leave the last 20 as the session writes more, after those read before', async () => {
    const count = { n: 30 }
    transcript(count)
    const c = new Computer({ name: '', credential }, hooks)
    const shown = () => [...ids(c.earlierOf('s1').value.turns), ...ids(c.turnsOf('s1').value.value ?? [])]
    c.loadTurns('s1')
    await vi.waitFor(() => expect(shown()).toEqual(ids(turns(11, 30))))
    await c.loadEarlier('s1')
    count.n = 33
    c.loadTurns('s1')
    await vi.waitFor(() => expect(shown()).toEqual(ids(turns(1, 33))))
    expect(c.earlierOf('s1').value.more).toBe(false)
  })

  it('shows nothing of a page read before a turn that no longer shows first', async () => {
    const count = { n: 40 }
    let go = () => {}
    const held = new Promise<void>((r) => {
      go = r
    })
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (input) => {
        const q = new URL(String(input), 'http://page').searchParams
        if (q.has('before')) {
          await held
          return answer({ schema: 'tmag/v2', turns: turns(1, 20), earlier: false })
        }
        return answer({ schema: 'tmag/v2', turns: turns(count.n - 19, count.n), earlier: true })
      }),
    )
    const c = new Computer({ name: '', credential }, hooks)
    c.loadTurns('s1')
    await vi.waitFor(() => expect(ids(c.turnsOf('s1').value.value ?? [])).toEqual(ids(turns(21, 40))))
    const paging = c.loadEarlier('s1')
    // More turns than a read gives go by meanwhile.
    count.n = 70
    c.loadTurns('s1')
    await vi.waitFor(() => expect(ids(c.turnsOf('s1').value.value ?? [])).toEqual(ids(turns(51, 70))))
    go()
    await paging
    expect(c.earlierOf('s1').value).toEqual({ turns: [], more: true })
  })

  it('says nothing of turns before where tmag does not, and reads none', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => answer({ schema: 'tmag/v2', turns: turns(1, 20) }))
    vi.stubGlobal('fetch', fetch)
    const c = new Computer({ name: '', credential }, hooks)
    c.loadTurns('s1')
    await vi.waitFor(() => expect(c.turnsOf('s1').value.value).toHaveLength(20))
    expect(c.earlierOf('s1').value).toEqual({ turns: [] })
    await c.loadEarlier('s1')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('fails as the read of the turns before did, and shows what it showed', async () => {
    const gone = { schema: 'tmag/v2', error: { code: 'not_found', message: 'no turn t21 in its transcript' } }
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (input) =>
        String(input).includes('before=')
          ? answer(gone, 404)
          : answer({ schema: 'tmag/v2', turns: turns(21, 40), earlier: true }),
      ),
    )
    const c = new Computer({ name: '', credential }, hooks)
    c.loadTurns('s1')
    await vi.waitFor(() => expect(c.turnsOf('s1').value.value).toHaveLength(20))
    await expect(c.loadEarlier('s1')).rejects.toMatchObject({ code: 'not_found' })
    expect(c.earlierOf('s1').value).toEqual({ turns: [], more: true })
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
describe('last turn', () => {
  afterEach(() => vi.useRealTimers())

  // A Claude Code session that ended turn t2, as tmag reports it, of a computer that reads its
  // last turn as given: one that lags what tmag reports, or the turn whole.
  function lastOf(given: { id: string; reply: string }) {
    vi.useFakeTimers({ now: 1_000_000 })
    let turn = given
    const read = vi.fn<typeof globalThis.fetch>(async () =>
      answer({ schema: 'tmag/v2', turns: [{ prompts: [{ text: 'go' }], ...turn }] }),
    )
    vi.stubGlobal('fetch', read)
    const c = new Computer({ name: '', credential }, hooks)
    c.view.value = apply(empty, {
      type: 'snapshot',
      seq: 1,
      sessions: [{ id: 's1', agent: 'claude', state: 'idle', turn: 't2' }],
      panes: [],
    })
    // ended reports the session's next turn ended, and has its reads give it whole.
    const ended = () => {
      turn = { id: 't3', reply: 'done' }
      c.view.value = apply(c.view.value, {
        type: 'event',
        event: {
          seq: 2,
          time: '2026-12-09T00:00:00Z',
          agent: 'claude',
          session: 's1',
          event: 'Stop',
          state: 'idle',
          turn: 't3',
        },
      })
    }
    return { c, read, ended }
  }

  it('reads a last turn that lags what tmag reports again three times, however many ask for it, when', async () => {
    const { c, read } = lastOf({ id: 't1', reply: 'earlier' })
    c.loadLast('s1', 'idle//t2/')
    await vi.advanceTimersByTimeAsync(1500)
    // The session shows somewhere else meanwhile, as another names it.
    c.loadLast('s1', 'idle//t2/')
    await vi.advanceTimersByTimeAsync(4000)
    expect(read).toHaveBeenCalledTimes(4)
    // Asked once more after, it reads nothing more for the same state and turn.
    c.loadLast('s1', 'idle//t2/')
    await vi.advanceTimersByTimeAsync(4000)
    expect(read).toHaveBeenCalledTimes(4)
    // A later state reads again.
    c.loadLast('s1', 'working//t3/')
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledTimes(5)
  })

  it('reads a last turn once where it is the turn tmag reports, with its reply', async () => {
    const { c, read } = lastOf({ id: 't2', reply: 'done' })
    c.loadLast('s1', 'idle//t2/')
    await vi.advanceTimersByTimeAsync(5000)
    expect(read).toHaveBeenCalledTimes(1)
    expect(c.latest('s1')?.reply).toBe('done')
  })

  it('stops reading a lagging turn again once the session is in another state', async () => {
    const { c, read, ended } = lastOf({ id: 't2', reply: '' })
    c.loadLast('s1', 'idle//t2/')
    await vi.advanceTimersByTimeAsync(1500)
    ended()
    c.loadLast('s1', 'idle//t3/')
    await vi.advanceTimersByTimeAsync(5000)
    // Its first read and one again for the first state, then the later state's, which lags no more.
    expect(read).toHaveBeenCalledTimes(3)
    expect(c.latest('s1')?.reply).toBe('done')
  })
})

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

  it('reads what a place changed since its base as a session does, once for each time a session last ran there', async () => {
    const asked: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(async (input) => {
        const url = new URL(String(input), 'http://page')
        asked.push(url.search)
        if (url.searchParams.has('file')) {
          return answer({
            schema: 'tmag/v2',
            file: 'cmd/a.go',
            patch: '@@ -1 +1 @@\n-a\n+b\n',
            base: { ref: 'main', commit: 'a'.repeat(40) },
          })
        }
        return answer({ schema: 'tmag/v2', ...changes(url.searchParams.get('base') ?? 'HEAD', ['cmd/a.go']) })
      }),
    )
    const c = new Computer({ name: '', credential }, hooks)
    const place = { dir: '/r/.worktrees/a' }
    c.loadPlace(place.dir, 'at1')
    await vi.waitFor(() => expect(c.changesOf(place).value.value?.base?.ref).toBe('main'))
    c.loadPlace(place.dir, 'at1')
    c.loadPatch(place, 'cmd/a.go', 'a'.repeat(40))
    await vi.waitFor(() => expect(c.patchOf(place, 'cmd/a.go', 'a'.repeat(40)).value.value?.patch).toContain('+b'))
    // Only what is not committed, as the person asks.
    c.compare(place, 'HEAD')
    await vi.waitFor(() => expect(c.changesOf(place).value.value?.base?.ref).toBe('HEAD'))
    c.loadPlace(place.dir, 'at2')
    await vi.waitFor(() => expect(asked).toHaveLength(4))
    expect(asked).toEqual([
      '?dir=%2Fr%2F.worktrees%2Fa&base=main',
      `?dir=%2Fr%2F.worktrees%2Fa&file=cmd%2Fa.go&base=${'a'.repeat(40)}`,
      '?dir=%2Fr%2F.worktrees%2Fa&base=HEAD',
      '?dir=%2Fr%2F.worktrees%2Fa&base=HEAD',
    ])
    // A session's changes of the same path are another's.
    expect(c.changesOf(place.dir).value.value).toBeUndefined()
    expect(c.patchOf(place.dir, 'cmd/a.go', 'a'.repeat(40)).value.value).toBeUndefined()
  })
})

describe('keys', () => {
  // keyed is a computer whose watch delivers and that types keys, as info
  // says, with s1's screen read: tmag answers each read at once with a screen
  // of its own, unless the test holds reads, and each keys action as the
  // test lets it go.
  async function keyed(info: Partial<InfoDoc> = {}) {
    const acts: { body: Record<string, unknown>; go: (r: Response) => void }[] = []
    const held: (() => void)[] = []
    const w = { reads: 0, hold: false }
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>((input, init) => {
        if (new URL(String(input), 'http://page').pathname === '/v2/act')
          return new Promise((go) => acts.push({ body: JSON.parse(String(init?.body)), go }))
        const n = ++w.reads
        const doc = answer({ schema: 'tmag/v2', text: `screen ${n}`, screen: `screen ${n}` })
        return w.hold ? new Promise((go) => held.push(() => go(doc))) : Promise.resolve(doc)
      }),
    )
    const c = new Computer({ name: '', credential }, hooks)
    c.info.value = { version: '0.10.2', instance: 'i1', operations: ['read', 'keys'], ...info }
    c.live.value = true
    await c.loadScreen('s1')
    // act is the nth keys action, once it was asked.
    const act = async (n: number) => {
      await vi.waitFor(() => expect(acts.length).toBeGreaterThan(n))
      const a = acts[n] as (typeof acts)[number]
      return { body: a.body, go: (doc: unknown, status = 200) => a.go(answer(doc, status)) }
    }
    return { c, w, acts, held, act }
  }
  const receipt = (extra: Record<string, unknown> = {}) => ({ schema: 'tmag/v2', seq: 7, via: 'pane', ...extra })
  const shown = (c: Computer) => c.screenOf('s1').value.value?.screen

  it('types the keys a computer lists, else those every tmag that types keys types', () => {
    const c = new Computer({ name: '', credential }, hooks)
    c.info.value = { version: '0.10.2', instance: 'i1', operations: ['keys'] }
    for (const key of ['Enter', 'BTab', 'C-c', 'y', 'n', '0', '9']) expect(c.canKey(key), key).toBe(true)
    for (const key of ['a', 'Home', 'C-d', '!']) expect(c.canKey(key), key).toBe(false)
    c.info.value = { version: '0.11.0', instance: 'i1', operations: ['keys'], keys: ['Enter', 'Home', 'a'] }
    for (const key of ['Enter', 'Home', 'a']) expect(c.canKey(key), key).toBe(true)
    expect(c.canKey('y')).toBe(false)
    // One that types no keys types none of them.
    c.info.value = { version: '0.11.0', instance: 'i1', operations: ['read'], keys: ['a'] }
    expect(c.canKey('a')).toBe(false)
  })

  it('shows the screen tmag read once the keys were typed, and reads it no more', async () => {
    const { c, w, act } = await keyed()
    const line = c.lineOf('s1')
    line.text.value = 'ls'
    const pressed = c.press('s1', 'Enter')
    expect(c.keysWait('s1')).toBe('busy')
    const first = await act(0)
    expect(first.body).toEqual({ verb: 'keys', target: 's1', screen: 'screen 1', keys: ['Enter'], text: 'ls' })
    // What the person writes meanwhile stays for the next key.
    line.text.value = 'ls -l'
    first.go(receipt({ read: { text: 'after', screen: 'after 1' } }))
    await pressed
    expect(shown(c)).toBe('after 1')
    expect(c.keysWait('s1')).toBeUndefined()
    expect(line.text.value).toBe(' -l')
    expect(w.reads).toBe(1)
  })

  it('reads the screen again where tmag read none, and keys wait for it', async () => {
    const { c, w, held, act } = await keyed()
    w.hold = true
    const pressed = c.press('s1', 'y')
    ;(await act(0)).go(receipt())
    await vi.waitFor(() => expect(held).toHaveLength(1))
    expect(c.keysWait('s1')).toBe('busy')
    held[0]?.()
    await pressed
    expect(shown(c)).toBe('screen 2')
    expect(c.keysWait('s1')).toBeUndefined()
  })

  it('sends the keys pressed while keys are on their way after them, in one action, on the screen read since', async () => {
    const { c, acts, act } = await keyed()
    c.lineOf('s1').text.value = 'typed'
    const pressed = c.press('s1', '1')
    // Those that follow wait, and are done with as they are taken.
    for (const key of ['2', '3', 'Enter']) await expect(c.press('s1', key)).resolves.toBeUndefined()
    ;(await act(0)).go(receipt({ read: { text: 'after', screen: 'after 1' } }))
    const second = await act(1)
    expect(second.body).toEqual({ verb: 'keys', target: 's1', screen: 'after 1', keys: ['2', '3', 'Enter'] })
    c.press('s1', 'y')
    second.go(receipt())
    // Where tmag read no screen, the page reads it before the keys that followed go on it.
    expect((await act(2)).body).toEqual({ verb: 'keys', target: 's1', screen: 'screen 2', keys: ['y'] })
    ;(await act(2)).go(receipt({ read: { text: 'after', screen: 'after 3' } }))
    await pressed
    expect(acts).toHaveLength(3)
    expect(c.lineOf('s1').pending).toEqual([])
    expect(c.keysWait('s1')).toBeUndefined()
  })

  it('takes no more keys to follow than one action types', async () => {
    const { c, act } = await keyed()
    const pressed = c.press('s1', 'y')
    for (let i = 0; i < 40; i++) c.press('s1', String(i % 10))
    expect(c.lineOf('s1').pending).toHaveLength(32)
    ;(await act(0)).go(receipt({ read: { text: 'after', screen: 'after 1' } }))
    const second = await act(1)
    expect(second.body.keys).toHaveLength(32)
    second.go(receipt({ read: { text: 'after', screen: 'after 2' } }))
    await pressed
  })

  it('drops the keys that follow keys tmag did not type, and reads the screen again', async () => {
    const { c, w, acts, act } = await keyed()
    const pressed = c.press('s1', 'y')
    c.press('s1', 'n')
    ;(await act(0)).go(
      { schema: 'tmag/v2', error: { code: 'refused:changed', message: 'the screen changed since it was read' } },
      409,
    )
    await expect(pressed).rejects.toMatchObject({ code: 'refused:changed' })
    expect(c.lineOf('s1').pending).toEqual([])
    await vi.waitFor(() => expect(w.reads).toBe(2))
    await vi.waitFor(() => expect(c.keysWait('s1')).toBeUndefined())
    expect(acts).toHaveLength(1)
  })

  it('drops the keys that follow keys slow to be typed, or a screen it could not read', async () => {
    const { c, w, acts, act } = await keyed()
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const slow = c.press('s1', 'y')
      c.press('s1', 'n')
      now += 1_501
      ;(await act(0)).go(receipt({ read: { text: 'after', screen: 'after 1' } }))
      await slow
      expect(acts).toHaveLength(1)
      expect(c.lineOf('s1').pending).toEqual([])
      // Nor on a screen that could not be read again.
      let typed = 0
      vi.mocked(fetch).mockImplementation(async (input) => {
        if (new URL(String(input), 'http://page').pathname === '/v2/act') {
          typed++
          return answer(receipt())
        }
        w.reads++
        return answer({ schema: 'tmag/v2', error: { code: 'backend', message: 'not now' } }, 503)
      })
      const unread = c.press('s1', 'y')
      c.press('s1', 'n')
      await unread
      expect(typed).toBe(1)
      expect(c.keysWait('s1')).toBe('stale')
      expect(c.lineOf('s1').pending).toEqual([])
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('keeps a screen keys read over one a read that began before them gives later', async () => {
    const { c, w, held, act } = await keyed()
    w.hold = true
    void c.loadScreen('s1')
    await vi.waitFor(() => expect(held).toHaveLength(1))
    const pressed = c.press('s1', 'y')
    ;(await act(0)).go(receipt({ read: { text: 'after', screen: 'after 1' } }))
    await pressed
    held[0]?.()
    await vi.waitFor(() => expect(w.reads).toBe(2))
    await new Promise((r) => setTimeout(r, 10))
    expect(shown(c)).toBe('after 1')
    expect(c.keysWait('s1')).toBeUndefined()
  })

  // What tmag read once keys were typed may be older than a screen the page
  // read while they were on their way: it never shows over that, and keys
  // that follow go on a screen the page reads after them.
  it('reads the screen again where the page read it while keys were on their way, before keys that follow go on it', async () => {
    const { c, w, act } = await keyed()
    const seen: (string | undefined)[] = []
    const stop = c.screenOf('s1').subscribe((r) => seen.push(r.value?.screen))
    const pressed = c.press('s1', 'y')
    c.press('s1', 'n')
    const first = await act(0)
    await c.loadScreen('s1')
    first.go(receipt({ read: { text: 'after', screen: 'after 1' } }))
    const second = await act(1)
    expect(second.body).toEqual({ verb: 'keys', target: 's1', screen: 'screen 3', keys: ['n'] })
    second.go(receipt({ read: { text: 'after', screen: 'after 2' } }))
    await pressed
    stop()
    expect(seen).toEqual(['screen 1', 'screen 2', 'screen 3', 'after 2'])
    expect(w.reads).toBe(3)
  })

  it('reads the screen once more after a read that began while keys were on their way, before keys that follow go on it', async () => {
    const { c, w, held, act } = await keyed()
    const seen: (string | undefined)[] = []
    const stop = c.screenOf('s1').subscribe((r) => seen.push(r.value?.screen))
    const pressed = c.press('s1', 'y')
    c.press('s1', 'n')
    const first = await act(0)
    w.hold = true
    void c.loadScreen('s1')
    await vi.waitFor(() => expect(held).toHaveLength(1))
    first.go(receipt({ read: { text: 'after', screen: 'after 1' } }))
    // The read still on its way when they arrived is let go once the page asked to read again.
    await vi.waitFor(() => expect(c.lineOf('s1').typed.value).toBeGreaterThan(0))
    held[0]?.()
    await vi.waitFor(() => expect(held).toHaveLength(2))
    expect(c.keysWait('s1')).toBe('busy')
    held[1]?.()
    const second = await act(1)
    expect(second.body).toEqual({ verb: 'keys', target: 's1', screen: 'screen 3', keys: ['n'] })
    second.go(receipt({ read: { text: 'after', screen: 'after 2' } }))
    await pressed
    stop()
    expect(seen).toEqual(['screen 1', 'screen 2', 'screen 3', 'after 2'])
  })

  it('waits while the watch does not deliver, or the screen could not be read', async () => {
    const { c, acts } = await keyed()
    c.live.value = false
    expect(c.keysWait('s1')).toBe('stale')
    await c.press('s1', 'y')
    expect(acts).toHaveLength(0)
    c.live.value = true
    c.screenOf('s1').value = { ...c.screenOf('s1').value, error: new Error('not now') }
    expect(c.keysWait('s1')).toBe('stale')
  })
})
