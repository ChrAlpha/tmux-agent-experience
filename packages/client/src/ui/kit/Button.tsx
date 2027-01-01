import type { ButtonHTMLAttributes, ComponentChildren, Ref } from 'preact'
import { cls } from './cls'
import { Icon, type IconName } from './Icon'

type Native = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'class' | 'icon' | 'size' | 'ref'>

// Button is a control that does one thing: primary for the one thing to do
// here, secondary beside it, plain for the rest, danger for what cannot be
// taken back. It may lead with an icon and end with the key that does the
// same, and says it is busy while what it runs is on its way.
export function Button({
  kind = 'secondary',
  size,
  icon,
  kbd,
  busy,
  block,
  class: name,
  children,
  type = 'button',
  disabled,
  ref,
  ...rest
}: Native & {
  kind?: 'primary' | 'secondary' | 'plain' | 'danger'
  size?: 'sm'
  icon?: IconName
  kbd?: string
  busy?: boolean
  block?: boolean
  class?: string
  children?: ComponentChildren
  ref?: Ref<HTMLButtonElement>
}) {
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      class={cls('btn', `btn-${kind}`, size && `btn-${size}`, block && 'btn-block', name)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
    >
      {busy ? (
        <span class="spin" aria-hidden="true" />
      ) : (
        icon && <Icon name={icon} size={size === 'sm' ? 'sm' : undefined} />
      )}
      {children}
      {kbd && <Kbd>{kbd}</Kbd>}
    </button>
  )
}

// IconButton is a square control that shows only its icon, and names what
// it does to assistive technology and in its title.
export function IconButton({
  icon,
  label,
  size,
  class: name,
  type = 'button',
  ref,
  ...rest
}: Native & {
  icon: IconName
  label: string
  size?: 'xs'
  class?: string
  ref?: Ref<HTMLButtonElement>
}) {
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      class={cls('btn-icon', size && `btn-${size}`, name)}
      aria-label={label}
      title={rest.title ?? label}
    >
      <Icon name={icon} size={size === 'xs' ? 'sm' : undefined} />
    </button>
  )
}

/** Kbd is a key the person may press, as the page names it. */
export const Kbd = ({ children }: { children: ComponentChildren }) => (
  <span class="kbd" aria-hidden="true">
    <kbd>{children}</kbd>
  </span>
)
