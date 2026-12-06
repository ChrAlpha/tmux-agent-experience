// The page's icons, in the manner of Segoe MDL2: thin strokes with square
// ends and mitred corners, in the colour of the text around them, drawn on
// a 24-unit grid, hidden from assistive technology, which reads the label of
// what holds them. A bar draws them at 24 px; text beside them sets smaller.

import type { ComponentChildren } from 'preact'

// Icon draws a glyph at a size with one visual weight: strokes of 1.5 px
// from 20 px up, 1.25 px below, whatever the size scales the grid by.
function Icon({ children, size = 20 }: { children: ComponentChildren; size?: number }) {
  return (
    <svg
      class="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={((size >= 20 ? 1.5 : 1.25) * 24) / size}
      stroke-linecap="square"
      stroke-linejoin="miter"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

export const Back = () => (
  <Icon>
    <path d="M12 5.5L5.5 12l6.5 6.5M5.5 12h13" />
  </Icon>
)
export const Plus = () => (
  <Icon>
    <path d="M12 4v16M4 12h16" />
  </Icon>
)
export const Send = () => (
  <Icon>
    <path d="M3.5 4l17 8-17 8 2.5-8zM6 12h7" />
  </Icon>
)
export const Stop = () => (
  <Icon>
    <circle cx="12" cy="12" r="9" />
    <rect x="8.5" y="8.5" width="7" height="7" fill="currentColor" stroke="none" />
  </Icon>
)
export const Computers = () => (
  <Icon>
    <path d="M3 4.5h18v11H3zM8 19.5h8M12 15.5v4" />
  </Icon>
)
export const Folder = () => (
  <Icon>
    <path d="M3 5.5h6l2 2h10v11H3z" />
  </Icon>
)
export const Branch = () => (
  <Icon size={14}>
    <circle cx="6" cy="5.5" r="2" />
    <circle cx="6" cy="18.5" r="2" />
    <circle cx="18" cy="7.5" r="2" />
    <path d="M6 7.5v9M18 9.5c0 4.5-6 3.5-11 7" />
  </Icon>
)
export const Next = () => (
  <Icon size={16}>
    <path d="M9 5l7 7-7 7" />
  </Icon>
)
export const Down = () => (
  <Icon size={16}>
    <path d="M5 9l7 7 7-7" />
  </Icon>
)
export const Up = () => (
  <Icon>
    <path d="M12 19.5V5M5.5 11.5L12 5l6.5 6.5" />
  </Icon>
)
export const Copy = () => (
  <Icon size={16}>
    <path d="M8.5 8.5h11v11h-11zM15.5 8.5v-4h-11v11h4" />
  </Icon>
)
export const Shell = () => (
  <Icon>
    <path d="M3.5 5.5h17v13h-17zM7.5 9.5l2.5 2.5-2.5 2.5M12.5 15h4" />
  </Icon>
)
export const More = () => (
  <Icon>
    <path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="2.5" stroke-linecap="round" />
  </Icon>
)
export const Chat = () => (
  <Icon size={40}>
    <path d="M3.5 4.5h17v12h-9l-5 4v-4h-3z" />
  </Icon>
)
export const Check = () => (
  <Icon size={16}>
    <path d="M4.5 12.5l5 5 10-11" />
  </Icon>
)
export const Close = () => (
  <Icon>
    <path d="M6 6l12 12M18 6L6 18" />
  </Icon>
)

// The keys of the key bar that have no letters of their own.
export const KeyUp = () => (
  <Icon size={18}>
    <path d="M12 19V5M6 11l6-6 6 6" />
  </Icon>
)
export const KeyDown = () => (
  <Icon size={18}>
    <path d="M12 5v14M6 13l6 6 6-6" />
  </Icon>
)
export const KeyLeft = () => (
  <Icon size={18}>
    <path d="M19 12H5M11 6l-6 6 6 6" />
  </Icon>
)
export const KeyRight = () => (
  <Icon size={18}>
    <path d="M5 12h14M13 6l6 6-6 6" />
  </Icon>
)
export const KeyEnter = () => (
  <Icon size={18}>
    <path d="M19 5v8H6M10 9l-4 4 4 4" />
  </Icon>
)
export const KeyShift = () => (
  <Icon size={16}>
    <path d="M12 4l7 8h-4v7H9v-7H5z" />
  </Icon>
)
export const KeySpace = () => (
  <Icon size={18}>
    <path d="M4 10v4h16v-4" />
  </Icon>
)
export const KeyBackspace = () => (
  <Icon size={18}>
    <path d="M8 5h12v14H8l-5-7zM11 9l6 6M17 9l-6 6" />
  </Icon>
)
