import { cls } from './cls'

/** An option of a segmented control: its value, label, and whether it may be chosen. */
export interface SegOption<T extends string> {
  value: T
  label: string
  disabled?: boolean
}

// Seg is a segmented control: one capsule, a thumb that slides to what is
// chosen. It is a list of tabs to assistive technology, each tab what it
// shows.
export function Seg<T extends string>({
  options,
  value,
  onChange,
  label,
  block,
  class: name,
}: {
  options: readonly SegOption<T>[]
  value: T
  onChange: (value: T) => void
  label: string
  block?: boolean
  class?: string
}) {
  const at = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  )
  return (
    <div
      class={cls('seg', block && 'seg-block', name)}
      role="tablist"
      aria-label={label}
      style={{ '--n': options.length, '--i': at }}
    >
      <span class="seg-thumb" aria-hidden="true" />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          class="seg-opt"
          aria-selected={o.value === value}
          disabled={o.disabled}
          onClick={() => o.value !== value && onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
