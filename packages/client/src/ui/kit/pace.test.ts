import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pace, rereads } from './pace'

// The window the page shows in: whether it is hidden or has the focus, and
// what hears it change.
const window = { hidden: false, focused: true }
const heard = new Map<string, () => void>()

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
  Object.assign(window, { hidden: false, focused: true })
  heard.clear()
  const hear = (type: string, f: () => void) => heard.set(type, f)
  const unhear = (type: string) => heard.delete(type)
  vi.stubGlobal('document', {
    get hidden() {
      return window.hidden
    },
    hasFocus: () => window.focused,
    addEventListener: hear,
    removeEventListener: unhear,
  })
  vi.stubGlobal('addEventListener', hear)
  vi.stubGlobal('removeEventListener', unhear)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// change makes the window hidden, shown, focused or not, as the browser tells the page.
const change = (to: Partial<typeof window>, event: 'focus' | 'visibilitychange') => {
  Object.assign(window, to)
  heard.get(event)?.()
}

describe('pace', () => {
  it('reads every two seconds with the focus, every six without it, and not while hidden', () => {
    expect(pace(false, true)).toBe(2_000)
    expect(pace(false, false)).toBe(6_000)
    expect(pace(true, false)).toBeUndefined()
    expect(pace(true, true)).toBeUndefined()
  })
})

describe('rereads', () => {
  it('reads again every two seconds while the window has the focus', async () => {
    const read = vi.fn()
    const stop = rereads(read)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(read).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(read).toHaveBeenCalledTimes(3)
    stop()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(read).toHaveBeenCalledTimes(3)
    expect(heard.size).toBe(0)
  })

  it('reads every six seconds while the window shows without the focus, and at once as it gets it back', async () => {
    const read = vi.fn()
    const stop = rereads(read)
    window.focused = false
    // The read due at two seconds waits until the read before is six seconds old.
    await vi.advanceTimersByTimeAsync(5_999)
    expect(read).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(read).toHaveBeenCalledTimes(1)
    change({ focused: true }, 'focus')
    expect(read).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(read).toHaveBeenCalledTimes(3)
    stop()
  })

  it('reads nothing while the window is hidden, and at once as it shows again, once though it gets the focus too', async () => {
    const read = vi.fn()
    const stop = rereads(read)
    change({ hidden: true, focused: false }, 'visibilitychange')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(read).not.toHaveBeenCalled()
    change({ hidden: false }, 'visibilitychange')
    change({ focused: true }, 'focus')
    expect(read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(read).toHaveBeenCalledTimes(2)
    stop()
  })

  it('reads at once on the focus only once the read before is due', async () => {
    const read = vi.fn()
    const stop = rereads(read)
    window.focused = false
    await vi.advanceTimersByTimeAsync(1_000)
    change({ focused: true }, 'focus')
    expect(read).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(read).toHaveBeenCalledTimes(1)
    stop()
  })
})
