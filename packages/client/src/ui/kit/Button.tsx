import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ComponentChildren } from 'preact'
import { back } from '../../store'
import { Lamp, native } from '../axiom'
import { Back } from '../icons'
import { cls } from './cls'

// The page's controls, drawn by what they do rather than in one grey: the
// one thing to do on a screen is filled with the accent; what else may be
// done is its words in the accent; what takes something away opens a
// confirmation in neutral words, whose last step alone is red.

export type Kind = 'filled' | 'flat' | 'neutral' | 'danger'

type Common = {
  kind?: Kind
  compact?: boolean
  wide?: boolean
  class?: string
  children: ComponentChildren
}

type AsButton = Common & Omit<ButtonHTMLAttributes, 'class' | 'children'> & { href?: undefined }
type AsLink = Common & Omit<AnchorHTMLAttributes, 'class' | 'children'> & { href: string }

// Button is a button, or with an address a link that looks like one.
export function Button(props: AsButton | AsLink) {
  const { kind = 'flat', compact, wide, class: name, children, ...rest } = props
  const look = cls('btn', kind, compact && 'compact', wide && 'wide', name)
  if (typeof rest.href === 'string') {
    return (
      <a class={look} {...(rest as AnchorHTMLAttributes)}>
        <Lamp />
        {children}
      </a>
    )
  }
  return (
    <button type="button" class={look} {...(rest as ButtonHTMLAttributes)}>
      <Lamp />
      {children}
    </button>
  )
}

// IconButton is a glyph the person presses, named for assistive technology:
// in a bar, or beside a field. With an address it is a link.
export function IconButton({
  label,
  href,
  onClick,
  disabled,
  pressed,
  class: name,
  children,
}: {
  label: string
  href?: string
  onClick?: (e: MouseEvent) => void
  disabled?: boolean
  pressed?: boolean
  class?: string
  children: ComponentChildren
}) {
  if (href !== undefined) {
    return (
      <a class={cls('icon-btn', name)} href={href} aria-label={label} title={label} onClick={onClick}>
        <Lamp />
        {children}
      </a>
    )
  }
  return (
    <button
      type="button"
      class={cls('icon-btn', name)}
      aria-label={label}
      title={label}
      disabled={disabled}
      aria-pressed={pressed}
      onClick={onClick}
    >
      <Lamp />
      {children}
    </button>
  )
}

// BackButton returns to where the person came from: a ring as Windows draws
// an app's back, leaning away from where it is pressed.
export function BackButton({ onClick = back }: { onClick?: () => void }) {
  return (
    <ax-pressure class="press" onDragStartCapture={native}>
      <Lamp />
      <button type="button" class="round back" aria-label="Back" onClick={onClick}>
        <span class="ring">
          <Back />
        </span>
      </button>
    </ax-pressure>
  )
}
