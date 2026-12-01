import { describe, expect, it } from 'vitest'
import { notifyLine, ourTopic, topic } from './alerts'

describe('notifyLine', () => {
  it("is README's recipe, opening the session, and the request it waits on, on the page", () => {
    expect(notifyLine('https://box.tail1234.ts.net', '', 'abcdefghijklmnopqrst')).toBe(
      `set -g @tmag-notify 'curl -fsS -m 10 -H "Title: $TMAG_TITLE" -H "Click: https://box.tail1234.ts.net/#/s/$TMAG_SESSION\${TMAG_REQUEST:+/r/$TMAG_REQUEST}" -d "$TMAG_MESSAGE" https://ntfy.sh/abcdefghijklmnopqrst'`,
    )
  })

  it('names another computer in the link, as the page reaches it', () => {
    expect(notifyLine('https://box.tail1234.ts.net', 'mini', 'topic')).toContain(
      `"Click: https://box.tail1234.ts.net/#/mini/s/$TMAG_SESSION\${TMAG_REQUEST:+/r/$TMAG_REQUEST}"`,
    )
  })
})

describe('topic', () => {
  it('is sixteen random bytes in hex, new each time', () => {
    const a = topic()
    expect(a).toMatch(/^[0-9a-f]{32}$/)
    expect(topic()).not.toBe(a)
  })
})

describe('ourTopic', () => {
  // A browser's storage, as the page keeps the topic in it.
  const storage = (held: Record<string, string> = {}) => ({
    held,
    getItem: (k: string) => held[k] ?? null,
    setItem: (k: string, v: string) => {
      held[k] = v
    },
  })

  it('is made once, then the one the browser keeps', () => {
    const s = storage()
    const first = ourTopic(s)
    expect(first).toMatch(/^[0-9a-f]{32}$/)
    expect(s.held['tmag.topic']).toBe(first)
    expect(ourTopic(s)).toBe(first)
  })

  it('keeps a topic it made before as it was, letters then', () => {
    const s = storage({ 'tmag.topic': 'kqzvwhbmrtyxpjfdnlsc' })
    expect(ourTopic(s)).toBe('kqzvwhbmrtyxpjfdnlsc')
    expect(s.held['tmag.topic']).toBe('kqzvwhbmrtyxpjfdnlsc')
  })

  it('replaces what is no topic ntfy takes', () => {
    for (const was of ['', "it's", 'two words', 'x'.repeat(65)]) {
      const s = storage({ 'tmag.topic': was })
      const made = ourTopic(s)
      expect(made).toMatch(/^[0-9a-f]{32}$/)
      expect(s.held['tmag.topic']).toBe(made)
    }
  })
})
