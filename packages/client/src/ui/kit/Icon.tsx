import { cls } from './cls'

// The page's icons, drawn on a 16 px grid in strokes of one and a half.
const paths = {
  'chev-l': <path d="M10 3.5 5.5 8l4.5 4.5" />,
  'chev-r': <path d="M6 3.5 10.5 8 6 12.5" />,
  'chev-d': <path d="M3.5 6 8 10.5 12.5 6" />,
  'chev-u': <path d="M3.5 10 8 5.5l4.5 4.5" />,
  plus: <path d="M8 3v10M3 8h10" />,
  more: (
    <>
      <circle cx="3.5" cy="8" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="8" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  copy: (
    <>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.75" />
      <path d="M10.5 3.25A.75.75 0 0 0 9.75 2.5h-6.5a.75.75 0 0 0-.75.75v6.5c0 .41.34.75.75.75" />
    </>
  ),
  check: <path d="m3.5 8.5 3 3 6-7" />,
  up: <path d="M8 13V3.5M4 7.5l4-4 4 4" />,
  down: <path d="M8 3v9.5M4 8.5l4 4 4-4" />,
  stop: <rect x="4.5" y="4.5" width="7" height="7" rx="1.5" />,
  branch: (
    <>
      <circle cx="5" cy="3.75" r="1.5" />
      <circle cx="5" cy="12.25" r="1.5" />
      <circle cx="11" cy="5.25" r="1.5" />
      <path d="M5 5.25v5.5M11 6.75c0 2.75-3 3.25-6 4" />
    </>
  ),
  sidebar: (
    <>
      <rect x="2.25" y="3" width="11.5" height="10" rx="2" />
      <path d="M6.25 3v10" />
    </>
  ),
  jump: (
    <path d="M9.25 2.75h4v4M13.25 2.75 8 8M11.5 9.75v2c0 .83-.67 1.5-1.5 1.5H4.25c-.83 0-1.5-.67-1.5-1.5V6c0-.83.67-1.5 1.5-1.5h2" />
  ),
  terminal: (
    <>
      <rect x="2" y="3" width="12" height="10" rx="2" />
      <path d="m5 6.5 2 1.75L5 10M8.5 10.25H11" />
    </>
  ),
  computer: (
    <>
      <rect x="2" y="3" width="12" height="8" rx="1.5" />
      <path d="M5.5 13.5h5M8 11v2.5" />
    </>
  ),
  phone: (
    <>
      <rect x="4.25" y="1.75" width="7.5" height="12.5" rx="2" />
      <path d="M7 12h2" />
    </>
  ),
  info: (
    <>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M8 7.25v3.5M8 5.25h.01" />
    </>
  ),
  x: <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" />,
  comment: (
    <path d="M3 4.25C3 3.56 3.56 3 4.25 3h7.5c.69 0 1.25.56 1.25 1.25v5.5c0 .69-.56 1.25-1.25 1.25H7.5l-2.75 2.25V11h-.5C3.56 11 3 10.44 3 9.75z" />
  ),
  file: (
    <>
      <path d="M9 2.5H5c-.83 0-1.5.67-1.5 1.5v8c0 .83.67 1.5 1.5 1.5h6c.83 0 1.5-.67 1.5-1.5V6z" />
      <path d="M9 2.5V6h3.5" />
    </>
  ),
  commit: (
    <>
      <circle cx="8" cy="8" r="2.5" />
      <path d="M1.75 8H5.5M10.5 8h3.75" />
    </>
  ),
  clock: (
    <>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M8 5v3.25l2 1.25" />
    </>
  ),
  play: <path d="M5 3.9v8.2c0 .4.44.64.77.42l6.15-4.1a.5.5 0 0 0 0-.84L5.77 3.48A.5.5 0 0 0 5 3.9z" />,
  resume: (
    <>
      <path d="M3.1 9.25A5 5 0 1 0 4.3 4.6" />
      <path d="M4.5 2v2.75H1.75" />
    </>
  ),
  send: <path d="M8 12.5V3.5M4 7.5l4-4 4 4" />,
  keyboard: (
    <>
      <rect x="1.75" y="4" width="12.5" height="8" rx="1.75" />
      <path d="M4.5 6.75h.01M7 6.75h.01M9.5 6.75h.01M12 6.75h.01M5.5 9.5h5" />
    </>
  ),
  link: (
    <>
      <path d="M6.75 9.25a2.75 2.75 0 0 0 3.9 0l2-2a2.75 2.75 0 0 0-3.9-3.9l-.6.6" />
      <path d="M9.25 6.75a2.75 2.75 0 0 0-3.9 0l-2 2a2.75 2.75 0 0 0 3.9 3.9l.6-.6" />
    </>
  ),
  bell: <path d="M4 10.75V7.5a4 4 0 0 1 8 0v3.25l1 1.25H3zM6.5 13.25a1.6 1.6 0 0 0 3 0" />,
  search: (
    <>
      <circle cx="7" cy="7" r="4.25" />
      <path d="m10.25 10.25 3.25 3.25" />
    </>
  ),
} satisfies Record<string, preact.JSX.Element>

export type IconName = keyof typeof paths

// Icon draws one of the page's icons, hidden from assistive technology:
// the control it sits in names what it does. A chevron says which it is,
// to turn as what its control opens opens.
export function Icon({ name, size, class: c }: { name: IconName; size?: 'sm' | 'xs'; class?: string }) {
  return (
    <svg
      class={cls('i', size && `i-${size}`, name.startsWith('chev-') && `i-${name}`, c)}
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  )
}
