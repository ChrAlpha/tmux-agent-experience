import { agentName } from '../../agents'

// Tag is an agent by the program the person runs, in mono, which names it
// by its makers' name to assistive technology and in its title.
export function Tag({ agent }: { agent: string }) {
  const name = agentName(agent)
  if (name === agent) return <span class="tag">{agent}</span>
  return (
    <span class="tag" title={name}>
      <span aria-hidden="true">{agent}</span>
      <span class="hidden">{name}</span>
    </span>
  )
}
