import type { RefObject } from 'preact'
import { useLayoutEffect } from 'preact/hooks'

// useGrow makes a text box as tall as what it holds, as far as its CSS lets
// it (a max-height under the room the screen has), whenever its text
// changes.
export function useGrow(box: RefObject<HTMLTextAreaElement | null>, text: string) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: the text sets the box's scrollHeight
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`
  }, [box, text])
}
