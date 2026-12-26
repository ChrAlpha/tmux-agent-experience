// The subset of tmag/http/v2 and tmag/v2 documents that tmag-telegram reads
// and writes. docs/http-api.md is the canonical specification.

/**
 * The minimum tmag release tmag-telegram requires. README.md names it too.
 */
export const minimum = '0.12.0'

// older reports whether version precedes than. Non-semver strings are treated
// as not older (for development builds).
export function older(version: string, than: string): boolean {
  const parse = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)/.exec(v)?.slice(1).map(Number)
  const a = parse(version)
  const b = parse(than)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) {
    const ai = a[i] ?? 0
    const bi = b[i] ?? 0
    if (ai !== bi) return ai < bi
  }
  return false
}

export type State = 'idle' | 'working' | 'blocked' | 'unknown'

export interface Actor {
  agent: string
  session?: string
  subagent?: string
}

export interface Request {
  id: string
  kind: string
  tool?: string
  since?: string
  agent?: string
}

export interface Answered {
  to: Actor
  turn: string
}

export interface Session {
  id: string
  agent: string
  state: State
  kind?: string
  reason?: string
  turn?: string
  since?: string
  cwd?: string
  runtime?: string
  capabilities: string[]
  requests: Request[]
  answered?: Answered
}

export interface Pane {
  server: string
  id: string
  target?: string
  window?: string
  cwd?: string
  command?: string
  agent?: string
  session?: string
}

export interface Event {
  seq: number
  time: string
  agent: string
  session: string
  event: string
  via?: string
  request?: string
  state?: State
  kind?: string
  reason?: string
  turn?: string
  since?: string
  cwd?: string
  runtime?: string
  capabilities?: string[]
  requests?: Request[]
  answered?: Answered
}

export type WatchDoc =
  | { type: 'snapshot'; seq: number; sessions?: Partial<Session>[]; panes?: Pane[] }
  | { type: 'event'; event: Event }
  | { type: 'panes'; panes?: Pane[] }

export interface InfoDoc {
  version: string
  instance: string
}

export interface RequestDoc {
  request: Request
  tool?: string
  input?: Record<string, unknown>
}

export interface LastReadDoc {
  turn?: string
  text: string
}

export interface TurnDoc {
  turns: { id: string; reply: string }[]
}

export type Action =
  | { verb: 'send'; target: string; text: string }
  | { verb: 'interrupt'; target: string }
  | {
      verb: 'answer'
      target: string
      request: string
      decision: 'allow' | 'deny'
      message?: string
    }

export interface ErrorDoc {
  error: { code: string; message: string }
}
