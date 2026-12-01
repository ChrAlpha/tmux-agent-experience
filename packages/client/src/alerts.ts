// Alerts: tmag runs @tmag-notify for the changes @tmag-alert names while
// the person is away from the terminal. The page sends none of its own; it
// writes the lines that send them through ntfy, each linking to the session
// on this page, and to the request it waits on when it waits on one, to one
// topic for every computer, which the browser keeps.

// topic is a name for an ntfy topic that no one comes upon: sixteen bytes
// from the browser's source of randomness, in hex.
export function topic(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Where the browser keeps the topic, beside the computers. */
const key = 'tmag.topic'

// ourTopic is the topic of every computer's alerts: the one the browser
// keeps, whichever the page made it as, or one made now and kept, so that
// one subscription in the ntfy app gets the alerts of every computer,
// whenever the page gave its line. What is kept is used only as a topic
// ntfy takes, which the line can hold as it is.
export function ourTopic(store: Pick<Storage, 'getItem' | 'setItem'> = localStorage): string {
  const kept = store.getItem(key)
  if (kept && /^[-_A-Za-z0-9]{1,64}$/.test(kept)) return kept
  const made = topic()
  store.setItem(key, made)
  return made
}

/** The line of ~/.tmux.conf that alerts on what the plugin alerts on unless told otherwise. */
export const alertLine = 'set -g @tmag-alert blocked,finished'

// notifyLine is the line of ~/.tmux.conf that sends a computer's alerts to
// an ntfy topic, as README.md's recipe does, each opening the session on
// the page at origin, which reaches the computer at name ('' for the one
// that serves it). The shell that runs it fills in what each alert is of.
export function notifyLine(origin: string, name: string, topic: string): string {
  const session = `${origin}/#/${name ? `${name}/` : ''}s/$TMAG_SESSION\${TMAG_REQUEST:+/r/$TMAG_REQUEST}`
  return `set -g @tmag-notify 'curl -fsS -m 10 -H "Title: $TMAG_TITLE" -H "Click: ${session}" -d "$TMAG_MESSAGE" https://ntfy.sh/${topic}'`
}
