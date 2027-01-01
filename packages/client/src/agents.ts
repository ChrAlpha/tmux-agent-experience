// The agents tmag knows, as the page names them and works with them: their
// makers' names; the command each takes to quit, which End puts in the line
// over a screen's keys for the person to send (/quit ends all five: Claude
// Code takes it as an alias of /exit, oh-my-pi as one of /exit too); and
// whether a refusal may say why, which tmag carries to Claude Code alone.

export interface Agent {
  /** What its makers call it. */
  label: string
  /** What quits it, typed at its prompt. */
  quit: string
  /** Whether it takes a message with a refusal. */
  refusalNote?: boolean
}

export const agents: Record<string, Agent> = {
  claude: { label: 'Claude Code', quit: '/quit', refusalNote: true },
  codex: { label: 'Codex', quit: '/quit' },
  pi: { label: 'Pi', quit: '/quit' },
  omp: { label: 'oh-my-pi', quit: '/quit' },
  agy: { label: 'Antigravity CLI', quit: '/quit' },
}

// agentName names an agent as its makers do.
export const agentName = (agent: string) => agents[agent]?.label ?? agent

// quitOf is what quits an agent, if the page knows it.
export const quitOf = (agent: string) => agents[agent]?.quit

// supportsRefusalNote says whether the person may tell an agent why they
// refuse what it asks.
export const supportsRefusalNote = (agent: string) => !!agents[agent]?.refusalNote
