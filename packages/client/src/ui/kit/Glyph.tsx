import type { Glyph as Kind } from '../../attention'
import { cls } from './cls'

export type { Glyph as Kind } from '../../attention'

/** What each glyph says, for the title over it and for assistive technology. */
export const glyphWords: Record<Kind, string> = {
  blocked: 'Needs you',
  failed: 'Failed',
  unseen: 'Finished, unseen',
  working: 'Working',
  quiet: 'Quiet: no word from it lately, may still be working',
  starting: 'Starting: no session yet',
  idle: 'Idle',
  place: 'A place agents left',
}

const shapes: Record<Kind, preact.JSX.Element> = {
  blocked: <rect x="4.25" y="4.25" width="7.5" height="7.5" rx="1.75" transform="rotate(45 8 8)" />,
  failed: (
    <>
      <rect x="2.75" y="2.75" width="10.5" height="10.5" rx="3" />
      <path d="M6.1 6.1l3.8 3.8M9.9 6.1l-3.8 3.8" />
    </>
  ),
  unseen: <circle cx="8" cy="8" r="4" />,
  working: <circle cx="8" cy="8" r="5.25" pathLength={100} stroke-dasharray="75 25" />,
  quiet: <circle cx="8" cy="8" r="5.25" pathLength={100} stroke-dasharray="75 25" transform="rotate(-135 8 8)" />,
  starting: <circle cx="8" cy="8" r="5.25" pathLength={100} stroke-dasharray="5.2 7.3" />,
  idle: <circle cx="8" cy="8" r="4.75" />,
  place: (
    <>
      <circle cx="5" cy="3.75" r="1.6" />
      <circle cx="5" cy="12.25" r="1.6" />
      <circle cx="11.25" cy="5.5" r="1.6" />
      <path d="M5 5.35v5.3M11.25 7.1c0 2.7-2.9 3.1-5.6 3.9" />
    </>
  ),
}

// Glyph is a session's state as a shape: what waits on the person in the
// colour of its demand, what works neutral and turning, what rests faint.
// It names its state to assistive technology unless what it stands beside
// says it (label false).
export function Glyph({ kind, label = true, class: name }: { kind: Kind; label?: boolean; class?: string }) {
  return (
    <span class={cls('gw', name)} title={glyphWords[kind]} data-glyph={kind}>
      <svg class={`g g-${kind}`} viewBox="0 0 16 16" aria-hidden="true">
        {shapes[kind]}
      </svg>
      {label && <span class="hidden">{glyphWords[kind]}</span>}
    </span>
  )
}
