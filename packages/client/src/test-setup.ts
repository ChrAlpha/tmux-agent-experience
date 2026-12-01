import { beforeEach, vi } from 'vitest'

// storage is a tab's storage as a browser gives a page one: what it holds
// are its own keys, which Object.keys lists. Each test gets its own, so that
// no test takes Node's Web Storage, which its releases give differently.
function storage(): Storage {
  const held: Record<string, string> = Object.create({
    get length() {
      return Object.keys(held).length
    },
    clear: () => {
      for (const k of Object.keys(held)) delete held[k]
    },
    getItem: (k: string) => (Object.hasOwn(held, k) ? held[k] : null),
    key: (i: number) => Object.keys(held)[i] ?? null,
    removeItem: (k: string) => {
      delete held[k]
    },
    setItem: (k: string, v: string) => {
      held[k] = String(v)
    },
  })
  return held as unknown as Storage
}

beforeEach(() => {
  vi.stubGlobal('localStorage', storage())
  vi.stubGlobal('sessionStorage', storage())
})
