import type { ComponentChildren } from 'preact'
import { useId } from 'preact/hooks'
import { cls } from './cls'

// Choice is one of a few to choose from, in a cell of a grid: a radio named
// by what it chooses, a note under its name, which describes it where the
// name does not say it already, and none to choose where it cannot be.
export function Choice({
  name,
  label,
  on,
  off = false,
  note,
  onPick,
  children,
}: {
  name: string
  label: string
  on: boolean
  off?: boolean
  note?: string
  onPick: () => void
  children?: ComponentChildren
}) {
  const id = useId()
  return (
    <label class={cls('choice', on && 'on', off && 'off')}>
      <input
        class="hidden"
        type="radio"
        name={name}
        checked={on}
        disabled={off}
        aria-label={label}
        aria-describedby={note && !label.includes(note) ? id : undefined}
        onClick={onPick}
      />
      <span class="choice-name">{children ?? label}</span>
      {note && (
        <span class="choice-note" id={id}>
          {note}
        </span>
      )}
    </label>
  )
}
