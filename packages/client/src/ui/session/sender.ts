/** Who sent a prompt, as the line tmag writes over an agent's says: its agent, its session, and whether it replies. */
export interface Sender {
  agent: string
  session: string
  reply: boolean
}

// sender reads the line tmag writes over a prompt an agent sent: "[tmag]
// From AGENT SESSION, another agent." or "[tmag] Reply from …".
export function sender(text: string): Sender | undefined {
  const m = /^\[tmag\] (From|Reply from) (\S+)(?: (\S+))?, another agent/.exec(text)
  if (!m) return undefined
  return { agent: m[2] ?? '', session: m[3] ?? '', reply: m[1] === 'Reply from' }
}
