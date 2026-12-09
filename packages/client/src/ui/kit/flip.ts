import type { RefObject } from 'preact'
import { useLayoutEffect } from 'preact/hooks'

// useFlip moves what a live list shows as it changes under the person,
// whatever changed it. What it lists carries `data-flip`, a key it keeps
// wherever it shows (a session's, never its place in the list): one that
// moves, to another place or another section, goes there from where it
// was, over what stays; one that comes fades in where it lands; one that
// goes leaves a copy of itself where it was, out of the flow and taking
// nothing, which fades as what lies below closes up. A part of one marked
// `data-face`, a mark or a count, fades in as what it shows changes in
// place. The list as it is first drawn does not move, nor what it first
// reads into a list that held nothing, nor anything where the person asks
// for less motion.
//
// It watches the list's elements rather than its renders, as a row may
// render on its own. What it lists in a part that leaves, a Fold that
// closes, goes with that part. A Fold moves the layout as it plays: what
// moves goes to where it rests once the folds have moved, drawn on its way
// wherever they put it meanwhile. The list is the copies' containing block.
export function useFlip(box: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => (box.current ? flip(box.current) : undefined), [box])
}

interface At {
  x: number
  y: number
}

interface Drawn extends At {
  el: HTMLElement
  w: number
  h: number
}

interface Move {
  from: At
  to: At
  // Where the layout put it when its frames were last set.
  at: At
  anim: Animation
}

const shift = (p: At, at: At) => `translate(${p.x - at.x}px, ${p.y - at.y}px)`

// A move's frames take it from where it was to where it rests, both as far
// from where the layout puts it now, over what stays where it is.
const frames = (m: Omit<Move, 'anim'>) => [
  { transform: shift(m.from, m.at), zIndex: 1 },
  { transform: shift(m.to, m.at), zIndex: 1 },
]

const moving = (a: Animation) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime)

// A change that only puts in or takes out the copies of what went is the
// list's own.
const ours = (r: MutationRecord) =>
  r.type === 'childList' &&
  [...r.addedNodes, ...r.removedNodes].every((n) => n instanceof HTMLElement && n.classList.contains('flip-ghost'))

function flip(box: HTMLElement): () => void {
  const css = getComputedStyle(box)
  // A duration of the tokens, in milliseconds, as the build may write it in seconds.
  const ms = (name: string) => {
    const v = css.getPropertyValue(name).trim()
    return Number.parseFloat(v) * (v.endsWith('ms') ? 1 : 1000)
  }
  const [d1, d2, d3] = [ms('--d-1'), ms('--d-2'), ms('--d-3')]
  const ease = css.getPropertyValue('--ease').trim()
  const exit = css.getPropertyValue('--ease-exit').trim()
  const less = matchMedia('(prefers-reduced-motion: reduce)')
  const moves = new Map<HTMLElement, Move>()
  let drawn = new Map<string, Drawn>()
  let faces = new Map<string, string>()
  let frame = 0

  // What the list shows now, by key: not what a part that leaves holds as
  // it goes, nor a copy of what went.
  const shown = () => {
    const all = new Map<string, HTMLElement>()
    for (const el of box.querySelectorAll<HTMLElement>('[data-flip]')) {
      const out = el.closest('.out, .flip-ghost')
      if (out && box.contains(out)) continue
      const key = el.dataset.flip ?? ''
      if (!all.has(key)) all.set(key, el)
    }
    return all
  }

  // Where each is drawn, from the list's corner.
  const look = (els: Map<string, HTMLElement>) => {
    const b = box.getBoundingClientRect()
    const all = new Map<string, Drawn>()
    for (const [key, el] of els) {
      const r = el.getBoundingClientRect()
      all.set(key, { el, x: r.left - b.left, y: r.top - b.top, w: r.width, h: r.height })
    }
    return all
  }

  // Where each rests once every Fold that plays has opened or closed.
  const resting = (els: Map<string, HTMLElement>) => {
    const folds = [...box.querySelectorAll<HTMLElement>('.fold')]
    for (const f of folds)
      f.style.setProperty('grid-template-rows', f.classList.contains('out') ? '0fr' : '1fr', 'important')
    const all = look(els)
    for (const f of folds) f.style.removeProperty('grid-template-rows')
    return all
  }

  const leave = ({ el, x, y, w, h }: Drawn) => {
    const ghost = document.createElement('div')
    ghost.className = `${el.className} flip-ghost`
    for (const n of el.childNodes) ghost.append(n.cloneNode(true))
    ghost.inert = true
    ghost.setAttribute('aria-hidden', 'true')
    Object.assign(ghost.style, {
      position: 'absolute',
      left: `${x}px`,
      top: `${y}px`,
      width: `${w}px`,
      height: `${h}px`,
      margin: '0',
      pointerEvents: 'none',
    })
    box.append(ghost)
    const gone = () => ghost.remove()
    ghost.animate({ opacity: [1, 0] }, { duration: d2, easing: exit, fill: 'forwards' }).finished.then(gone, gone)
  }

  // What each shown part marked `data-face` shows, fading in what changed
  // in place in one that showed before.
  const face = (els: Map<string, HTMLElement>, before: Map<string, Drawn>, calm: boolean) => {
    const next = new Map<string, string>()
    for (const [key, el] of els)
      for (const part of el.querySelectorAll<HTMLElement>('[data-face]')) {
        const id = `${key} ${part.dataset.face}`
        const html = part.innerHTML
        next.set(id, html)
        if (!calm && before.has(key) && faces.get(id) !== html)
          part.animate({ opacity: [0, 1] }, { duration: d1, easing: ease })
      }
    faces = next
  }

  // Each frame something plays, a move's frames follow the layout the folds
  // move, and what is drawn where is read again, for a change that comes
  // meanwhile to start from what shows.
  const tick = () => {
    frame = 0
    const b = box.getBoundingClientRect()
    for (const [el, m] of moves) {
      const r = el.getBoundingClientRect()
      const t = new DOMMatrixReadOnly(getComputedStyle(el).transform)
      const at = { x: r.left - b.left - t.m41, y: r.top - b.top - t.m42 }
      if (Math.abs(at.x - m.at.x) + Math.abs(at.y - m.at.y) < 0.25) continue
      m.at = at
      ;(m.anim.effect as KeyframeEffect).setKeyframes(frames(m))
    }
    drawn = look(shown())
    if (box.getAnimations({ subtree: true }).some(moving)) frame = requestAnimationFrame(tick)
  }

  const changed = (records: MutationRecord[]) => {
    if (records.every(ours)) return
    const before = drawn
    const els = shown()
    const calm = less.matches || before.size === 0
    for (const m of moves.values()) m.anim.cancel()
    moves.clear()
    const at = look(els)
    if (!calm) {
      let rest: Map<string, Drawn> | undefined
      for (const [key, here] of at) {
        const { el } = here
        const was = before.get(key)
        if (!was) {
          el.animate({ opacity: [0, 1] }, { duration: d2, easing: ease })
          continue
        }
        if (Math.abs(was.x - here.x) < 0.5 && Math.abs(was.y - here.y) < 0.5) continue
        rest ??= resting(els)
        const m = { from: was, to: rest.get(key) ?? here, at: here }
        const anim = el.animate(frames(m), { duration: d3, easing: ease })
        moves.set(el, { ...m, anim })
        anim.finished.then(
          () => moves.get(el)?.anim === anim && moves.delete(el),
          () => undefined,
        )
      }
      for (const [key, was] of before) if (!els.has(key) && !was.el.isConnected && !was.el.closest('.out')) leave(was)
    }
    face(els, before, calm)
    observer.takeRecords()
    drawn = new Map(
      [...at].map(([key, d]) => {
        const from = moves.get(d.el)?.from
        return [key, from ? { ...d, x: from.x, y: from.y } : d]
      }),
    )
    if (!frame) frame = requestAnimationFrame(tick)
  }

  const observer = new MutationObserver(changed)
  observer.observe(box, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class'],
  })
  const els = shown()
  drawn = look(els)
  face(els, drawn, true)
  return () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
  }
}
