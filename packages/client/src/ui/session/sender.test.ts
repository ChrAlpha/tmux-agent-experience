import { describe, expect, it } from 'vitest'
import { byAgent, sender } from './sender'

const ask =
  '[tmag] From codex 0b000000-0000-7000-8000-00000000000b, another agent. Answer in your final message.\nreview'

// Who sent a prompt is what its transcript says, or, where it says nothing
// of who did, the line tmag writes over a prompt an agent sent.
describe('byAgent', () => {
  it('takes a peer for an agent, as Claude Code marks one', () => {
    expect(byAgent({ text: ask, from: 'peer' })).toBe(true)
  })

  it("takes a prompt under tmag's line for an agent's where the transcript names no sender, as Codex's and Pi's", () => {
    expect(byAgent({ text: ask })).toBe(true)
    expect(sender(ask)).toEqual({ agent: 'codex', session: '0b000000-0000-7000-8000-00000000000b', reply: false })
    const reply = '[tmag] Reply from claude 0a000000-0000-7000-8000-00000000000a, another agent, to your prompt.\nok'
    expect(byAgent({ text: reply })).toBe(true)
    expect(sender(reply)?.reply).toBe(true)
  })

  it("leaves to the person what they wrote, and tmag's own notice and a task to themselves", () => {
    expect(byAgent({ text: 'review the parser' })).toBe(false)
    const notice = '[tmag] Notice: codex 0b000000 ended without answering your prompt. No answer needed.'
    expect(byAgent({ text: notice })).toBe(false)
    expect(byAgent({ text: ask, from: 'task' })).toBe(false)
  })
})
