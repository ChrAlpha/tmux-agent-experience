import { describe, expect, it } from 'vitest'
import { Failure } from './api'
import { answered, explain, outcome } from './explain'

describe('explain', () => {
  it('says a computer that nothing answers for does not answer, and keeps what else it is told', () => {
    expect(explain(new Failure(0, 'network', 'the computer did not answer: Failed to fetch'))).toBe(
      'The computer does not answer.',
    )
    expect(explain(new Failure(502, 'http', 'no tmag serve answered /v2/read (HTTP 502)'))).toBe(
      'The computer does not answer.',
    )
    expect(explain(new Failure(404, 'http', 'no tmag serve answered /two/v2/read (HTTP 404)'))).toBe(
      'no tmag serve answered /two/v2/read (HTTP 404)',
    )
  })

  it('says a directory in no git repository has none to show', () => {
    expect(explain(new Failure(422, 'no_repository', 'no git repository: /home/me/notes'))).toBe(
      'Its directory is in no git repository.',
    )
  })
})

describe('outcome', () => {
  it('says why tmag showed no pane in tmux', () => {
    const none = new Failure(
      422,
      'not_found',
      'no tmux client is attached to the tmux server at /tmp/tmux-1000/default',
    )
    expect(outcome(none, 'jump')).toBe('Not shown: no terminal is attached to tmux there, or its pane closed.')
    const two = new Failure(422, 'ambiguous', 'ambiguous: 0a00 shows in %1 and %4')
    expect(outcome(two, 'jump')).toBe('Not shown: more than one pane shows it.')
  })

  it("says a refusal in the page's words, for the verb refused", () => {
    const busy = new Failure(
      409,
      'refused:busy',
      'refused (busy): 0b00 is working; tmag does not type into a busy pane',
    )
    expect(outcome(busy, 'send')).toBe(
      'Not sent: it cannot take a prompt while it works, or has not taken the last one yet. Send it again once it is idle.',
    )
    // Which session it was for says why: Codex in a terminal takes no
    // prompt while it works; any other has not taken the last one yet.
    const session = { id: 's', state: 'working' as const, capabilities: [], requests: [], subagents: [], owes: [] }
    expect(outcome(busy, 'send', { ...session, agent: 'codex', runtime: 'terminal' })).toBe(
      'Not sent: Codex in a terminal takes no prompt while it works. Send it once it is idle.',
    )
    expect(outcome(busy, 'send', { ...session, agent: 'codex', runtime: 'service' })).toBe(
      'Not sent: it has not taken the last prompt yet. Send this one in a few seconds.',
    )
    expect(outcome(busy, 'send', { ...session, agent: 'claude' })).toBe(
      'Not sent: it has not taken the last prompt yet. Send this one in a few seconds.',
    )
    expect(outcome(busy, 'interrupt')).toBe(
      'Not stopped: tmag sent it an interrupt moments ago, and it has not reported since.',
    )
    expect(
      outcome(new Failure(409, 'refused:changed', 'the answer hook of request r1 of 0a00 has left'), 'answer'),
    ).toBe('Not answered: it changed meanwhile. If it still asks, answer it in the terminal.')
    expect(outcome(new Failure(422, 'ended', '0a00 has ended'), 'send')).toBe('Not sent: the session has ended.')
  })

  it("says in tmag's words what it refused as asked wrongly, which did nothing", () => {
    const lacks = 'usage: omp is not on the PATH tmag runs with, the one the window it opens gets'
    expect(outcome(new Failure(400, 'usage', lacks), 'start')).toBe(
      'Not started: omp is not on the PATH tmag runs with, the one the window it opens gets',
    )
    expect(
      outcome(new Failure(400, 'usage', 'a prompt may not start with [tmag]; tmag writes that line'), 'send'),
    ).toBe('Not sent: a prompt may not start with [tmag]; tmag writes that line')
  })

  it("says in tmag's words why a start left no agent running", () => {
    const closed = 'claude started in %9, and its window closed before it showed a session'
    expect(outcome(new Failure(422, 'error', closed, { error: { code: 'error', message: closed } }), 'start')).toBe(
      closed,
    )
    // One whose agent runs, whose prompt then failed, may have had it.
    const started = new Failure(422, 'error', 'claude started as s1, then: lost', {
      error: { code: 'error', message: 'claude started as s1, then: lost' },
      started: { id: 's1', agent: 'claude' },
    })
    expect(outcome(started, 'start')).toBe(
      'It may or may not have happened, so check before trying again. tmag says: claude started as s1, then: lost',
    )
  })

  it('names a session it no longer knows only for a verb that names one', () => {
    const gone = 'no such agent: pane %11 is gone'
    expect(outcome(new Failure(422, 'not_found', gone), 'start')).toBe(gone)
    expect(outcome(new Failure(422, 'not_found', gone), 'send')).toBe('Not sent: tmag no longer knows this session.')
  })

  it("keeps tmag's message for a refusal the page does not know", () => {
    expect(outcome(new Failure(409, 'refused:new', 'refused (new): why'), 'send')).toBe('refused (new): why')
    expect(outcome(new Failure(409, 'refused:busy', 'refused (busy): why'), 'answer')).toBe('refused (busy): why')
  })

  it('says that an action whose answer is lost may have happened', () => {
    const unknown =
      'The computer did not say how it went, so it may or may not have happened: check before trying again.'
    expect(outcome(new Failure(0, 'network', 'the computer did not answer'), 'send')).toBe(unknown)
    expect(outcome(new Failure(200, 'receipt', 'no readable tmag receipt'), 'answer')).toBe(unknown)
    expect(outcome(new Failure(504, 'timeout', 'timed out'), 'answer')).toBe(unknown)
    expect(outcome(new Failure(502, 'backend', 'local command returned no JSON document'), 'send')).toBe(unknown)
    expect(outcome(new Failure(502, 'http', 'no tmag serve answered /v2/act (HTTP 502)'), 'interrupt')).toBe(unknown)
    expect(
      outcome(new Failure(422, 'error', 'typing into %3 failed, perhaps after the prompt was delivered'), 'send'),
    ).toBe(
      'It may or may not have happened, so check before trying again. tmag says: typing into %3 failed, perhaps after the prompt was delivered',
    )
    expect(outcome(new Failure(404, 'http', 'no tmag serve answered /v2/act (HTTP 404)'), 'send')).toBe(
      'no tmag serve answered /v2/act (HTTP 404)',
    )
  })
})

describe('answered', () => {
  const permission = { id: 'r', kind: 'permission', tool: 'Bash' }
  const plan = { id: 'r', kind: 'plan' }
  const question = { id: 'r', kind: 'question' }
  it('says what the person decided, the same on the request as in a list, which names the session', () => {
    expect(answered(permission, 'allow')).toBe('Allowed')
    expect(answered(permission, 'deny')).toBe('Denied')
    expect(answered(plan, 'allow')).toBe('Approved')
    expect(answered(plan, 'deny')).toBe('Kept planning')
    expect(answered(question, 'deny')).toBe('Declined')
    expect(answered({ id: 'r', kind: '' }, 'allow')).toBe('Allowed')
    expect(answered(permission, 'allow', {}, 'api')).toBe('Allowed api')
    expect(answered(permission, 'deny', {}, 'api')).toBe('Denied api')
  })
  it("says a question's answers after it", () => {
    expect(answered(question, 'allow', { 'Pick a color': 'red' })).toBe('Answered: red')
    expect(answered(question, 'allow', { 'Pick a color': 'red' }, 'billing')).toBe('Answered billing: red')
    expect(answered(question, 'allow', { Color: 'red', Size: 'small, large' })).toBe('Answered: red · small, large')
  })
})
