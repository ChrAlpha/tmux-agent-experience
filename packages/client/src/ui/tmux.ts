import type { Computer } from '../computer'
import type { Pane } from '../contract'
import { outcome } from '../explain'
import type { MenuItem } from './kit/Menu'
import { say } from './kit/Snackbar'
import { wide } from './wide'

// showInTmux is a menu's way from the page to the terminal at the desk,
// where tmux and the agent's own screen are the person's: tmux switches
// the client of the pane's server the person used last to the pane that
// shows target, a session as tmag proves which pane shows it when it
// jumps, or a pane. It is offered where a pane shows it, and where the
// page has room for a session beside its list, as on a computer at that
// desk; on a phone it would move a terminal nobody is looking at. A
// computer that does not answer may have closed the pane.
export function showInTmux(c: Computer, pane: Pane | undefined, target: string): MenuItem | null {
  if (!wide.value || !pane || !c.can('jump')) return null
  return {
    label: 'Show in tmux',
    onSelect: () => {
      c.act({ verb: 'jump', target }).then(
        () => say('Shown in tmux'),
        (e) => say(outcome(e, 'jump'), true),
      )
    },
    ...(c.live.value ? {} : { unless: 'The computer does not answer' }),
  }
}
