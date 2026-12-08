import type { ComponentChildren } from 'preact'
import { go } from '../../store'
import { Notices } from '../computers/Computers'
import { capturing, useKeys } from '../keys'
import { cls } from '../kit/cls'
import { NowBody, NowHead } from '../now/Now'
import { StatusLine } from './StatusLine'
import { listHidden } from './state'

// Desktop is the page beside a list: the list of sessions, the stage of
// what the person opened, and the status line under both, inert while a
// sheet covers them. While a pane's screen has the keyboard, the rest dims.
// [ hides the list or shows it again, c starts an agent, ? names every key.
export function Desktop({ stage, covered }: { stage: ComponentChildren; covered: boolean }) {
  useKeys({
    '[': () => (listHidden.value = !listHidden.value),
    c: () => go({ name: 'start', at: '' }),
    '?': () => document.querySelector<HTMLButtonElement>('.sl-keys')?.click(),
  })
  return (
    <div
      class={cls('d-shell', listHidden.value && 'list-hidden', capturing.value && 'capturing')}
      inert={covered || undefined}
    >
      <aside class="d-list" aria-label="Sessions" inert={listHidden.value || undefined}>
        <NowHead />
        <Notices />
        <NowBody />
      </aside>
      {stage}
      <StatusLine />
    </div>
  )
}
