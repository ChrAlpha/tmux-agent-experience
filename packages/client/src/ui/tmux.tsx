import type { Computer } from '../computer'
import type { Pane } from '../contract'
import { outcome } from '../explain'
import { wide } from './frame'
import { IconButton } from './kit/Button'
import { say } from './kit/say'

/** The way from the page to a session or a pane in tmux, and why it cannot be taken now, if it cannot. */
export interface Jump {
  show: () => void
  unless?: string
}

// jumpOf is the way from the page to the terminal at the desk, where tmux
// and the agent's own screen are the person's: tmux switches the client of
// the pane's server the person used last to the pane that shows target, a
// session as tmag proves which pane shows it when it jumps, or a pane. It
// is offered where a pane shows it, and where the page has room for a
// session beside its list, as on a computer at that desk; on a phone it
// would move a terminal nobody is looking at. A computer that does not
// answer may have closed the pane.
export function jumpOf(c: Computer, pane: Pane | undefined, target: string): Jump | null {
  if (!wide.value || !pane || !c.can('jump')) return null
  return {
    show: () => {
      c.act({ verb: 'jump', target }).then(
        () => say('Shown in tmux'),
        (e) => say(outcome(e, 'jump'), true),
      )
    },
    ...(c.live.value ? {} : { unless: 'The computer does not answer' }),
  }
}

// ShowInTmux is the glyph in a screen's bar that takes the way to tmux, as
// g does, there whenever it may be taken: the desk's terminal is one look
// away, not one more step in a menu.
export function ShowInTmux({ jump }: { jump: Jump }) {
  return (
    <IconButton
      icon="jump"
      label="Show in tmux"
      title={jump.unless ?? 'Show in tmux (g)'}
      disabled={!!jump.unless}
      onClick={jump.show}
    />
  )
}
