// The documents of tmag/http/v2 and the tmag/v2 documents it relays, as far as
// the page reads them. The repository's docs/http-api.md and its wiki's
// Architecture and Contracts page are the source; a field either may omit is
// optional here.

/**
 * The tmag release the page needs: the latest when it releases, whose tmag
 * code is the release commit's, so that the page's tests ran against
 * exactly it (client-release.yml checks that, reading this line as it is).
 * README.md names it too. The page keeps no code for a tmag before it.
 */
export const minimum = '0.12.0'

// older says whether a tmag version comes before another. A version that
// does not start with major.minor.patch is no older than any.
export function older(version: string, than: string): boolean {
  const parse = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)/.exec(v)?.slice(1).map(Number)
  const a = parse(version)
  const b = parse(than)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] ?? 0) < (b[i] ?? 0)
  return false
}

/** What a session is: unknown before its agent reported a state. */
export type State = 'idle' | 'working' | 'blocked' | 'unknown'

/** An agent session, as an obligation or a start names it. */
export interface Actor {
  agent: string
  session?: string
  subagent?: string
}

/** A prompt a session waits on: a permission, a question or a plan. */
export interface Request {
  id: string
  kind: string
  tool?: string
  since?: string
  /** Set when a subagent asks. */
  agent?: string
}

/** An answer a session owes the session that asked it, until it answers. */
export interface Obligation {
  id: string
  /** The session that asked. */
  to: Actor
  /** final: what the turn it started ends with; reply: a `tmag reply`. */
  kind: 'final' | 'reply'
  depth: number
  /** The turn a final ask started, once the session reported it. */
  turn?: string
  since: string
}

/** The last final ask a session answered: the session that asked, and the turn that answered it, the one the ask started. */
export interface Answered {
  to: Actor
  turn: string
}

export interface Session {
  id: string
  agent: string
  state: State
  kind?: string
  /** Why its last turn failed, with kind error. */
  reason?: string
  turn?: string
  since?: string
  cwd?: string
  runtime?: string
  capabilities: string[]
  requests: Request[]
  /** The ids of its running subagents. */
  subagents: string[]
  /** The answers it owes the sessions that asked it, oldest first. */
  owes: Obligation[]
  /** The agent session whose start of it recorded itself first. */
  started_by?: Actor
  /** The last ask it answered. */
  answered?: Answered
  /** When tmag last heard from it, which no event reports alone. */
  last_hook_at?: string
}

export interface Pane {
  server: string
  id: string
  target?: string
  /** Its window's name, as tmux shows it. */
  window?: string
  cwd?: string
  command?: string
  agent?: string
  session?: string
  evidence?: string
  view?: string
}

/** A logged change; one with a state reports its session in full. */
export interface Event {
  seq: number
  time: string
  agent: string
  session: string
  event: string
  state?: State
  kind?: string
  reason?: string
  turn?: string
  since?: string
  cwd?: string
  runtime?: string
  capabilities?: string[]
  requests?: Request[]
  subagents?: string[]
  owes?: Obligation[]
  started_by?: Actor
  answered?: Answered
  last_hook_at?: string
}

export type WatchDoc =
  | { type: 'snapshot'; seq: number; sessions?: Partial<Session>[]; panes?: Pane[] }
  | { type: 'event'; event: Event }
  | { type: 'panes'; panes?: Pane[] }

/** A tool call a session runs, since tmag saw it start; `agent` names the subagent that called it. */
export interface Call {
  tool: string
  agent?: string
  since?: string
}

/** A session as `list --json --calls` gives it: what it runs, and what its pane's title says it works on. */
export interface Running {
  id: string
  agent: string
  state: State
  turn?: string
  since?: string
  last_hook_at?: string
  calls: Call[]
  title?: string
}

/** `list --json --calls`: what every session runs, and when tmag read it, by its clock. */
export interface RunsDoc {
  at: string
  sessions: Running[]
}

/** A prompt of a turn; `from` marks one a person did not type. */
export interface Prompt {
  text: string
  from?: string
  /** When it was given, where the transcript says. */
  at?: string
}

/** What the agent wrote in a turn on its way to its reply, and when, where its transcript says; `cut`, where tmag cut its text. */
export interface Update {
  text: string
  at?: string
  cut?: boolean
}

export interface Turn {
  id: string
  prompts: Prompt[]
  reply: string
  /** Set when tmag cut the reply at its bound. */
  cut?: boolean
  /** When the transcript's first line of it was written, where the transcript says. */
  since?: string
  /** When its last line was: when it ended, or, while it runs, when it last wrote. */
  until?: string
  /** What the agent wrote in it other than its reply, oldest first: a read of the turns gives the last 20, each within 2 KiB; a turn read whole, all of them. */
  updates?: Update[]
  /** How many updates before those a read of the turns left out. */
  earlier_updates?: number
}

/** `read --turns N --json`, and with `--before TURN` the turns before that one. */
export interface TurnsDoc {
  turns: Turn[]
  /** Whether the transcript holds a turn before the first of these; absent for a declared agent, whose inbox gives its turns. */
  earlier?: boolean
}

/**
 * `read --lines N --json`: what the pane shows, as text and with its
 * terminal's colours, and the digest keys are typed against.
 */
export interface ScreenDoc {
  text: string
  /** The same lines with their SGR escapes. */
  ansi: string
  /** The pane's size in columns and rows. */
  width: number
  height: number
  /** What `keys --screen` takes: this screen, as it was read. */
  screen: string
  /** What the agent says it works on, its pane's title, where tmag says it. */
  title?: string
}

/** `request --json`: what a request asks, with the tool's input. */
export interface RequestDoc {
  request: Request
  tool?: string
  input?: Record<string, unknown>
}

/** `GET /v2/info`: the instance tmag serve answers for. */
export interface InfoDoc {
  version: string
  /** Stable for the computer: two addresses of one computer give the same. */
  instance: string
  /** Whether it sends alerts (`@tmag-notify` set, alerts on), unless serve could not read the options that say so. */
  notify?: boolean
  /** The keys `keys` presses, by tmux's names. */
  keys: string[]
}

/** The credential `POST /v2/pair` issues; the page keeps it. */
export interface Credential {
  id: string
  label: string
  token: string
}

export interface PairDoc {
  credential: Credential & { created?: string; expires?: string }
}

/** A credential as `GET /v2/credentials` lists it: never its token. */
export interface Device {
  id: string
  label: string
  created: string
  expires?: string
  /** The credential whose invitation paired it. */
  paired_by?: string
}

/** `GET /v2/credentials`: the credentials of the instance. */
export interface DevicesDoc {
  instance: string
  credentials: Device[]
}

/** `POST /v2/credentials/pair`: an invitation made on behalf of the request's credential. */
export interface InvitationDoc {
  pairing: { code: string; expires: string }
}

/** `POST /v2/credentials/revoke`: the credential revoked, and those revoked with it. */
export interface RevokedDoc {
  revoked: string
  paired: string[]
}

/** A file the work tree of a session's directory changed against HEAD, or since a base. */
export interface Changed {
  path: string
  /** git's two status letters against HEAD, staged then unstaged; "??" untracked; "  " none. */
  status: string
  /** With a base: A, M, D or T against it, "" for nothing left. */
  since?: string
  added?: number
  removed?: number
  binary?: boolean
  /** Kept through a filter tmag does not run: no counts, no patch. */
  filtered?: boolean
}

/** A commit HEAD made since a base. */
export interface Commit {
  id: string
  subject: string
  at: string
}

/** The base changes are compared with: the commit where HEAD's history meets the ref's. */
export interface Base {
  ref: string
  commit: string
  /** The commits HEAD made since, newest first. */
  commits: Commit[]
  /** How many more it made, earlier. */
  earlier_commits?: number
}

/** `changes --json`, with `--base` its base: what a session's directory changed. */
export interface ChangesDoc {
  changes: { dir: string; top: string; base?: Base; files: Changed[]; truncated?: boolean }
}

/** `changes --file PATH --json`: one file's patch, since the base when one is given. */
export interface PatchDoc {
  file: string
  patch: string
  /** With a base: the ref, and the commit the patch compared with, as a list names it. */
  base?: { ref: string; commit: string }
}

/**
 * The git repository a directory is in: its work tree's top, the main
 * worktree, and the branch its work tree has checked out, none when detached.
 */
export interface Repo {
  top: string
  main?: string
  branch?: string
}

/** A directory sessions ran in, when one last did, and its repository. */
export interface Place {
  dir: string
  at: string
  repo?: Repo
}

/** A template the person set as `@tmag-start-NAME`, and the agent it runs. */
export interface Template {
  name: string
  agent: string
  /** Set when the computer has no command the template runs. */
  missing?: boolean
  /** Whether a start of it with resume opens its agent's picker of conversations. */
  resume: boolean
}

/** An agent the computer can start: its command is there, and whether it resumes. */
export interface Startable {
  name: string
  resume: boolean
}

/** `dirs --json`: where an agent may start, and which agents can. */
export interface PlacesDoc {
  places: { home?: string; recent: Place[]; templates: Template[]; agents: Startable[] }
}

/** `dirs --json DIR`: a directory's subdirectories and its repository. */
export interface DirDoc {
  dir: {
    path: string
    parent?: string
    repo?: Repo
    dirs: { name: string; repo?: boolean }[]
    truncated?: boolean
  }
}

/** A pane: on which tmux server, and which. */
export interface PaneRef {
  server: string
  id: string
}

/** `start --json`: the pane a started agent runs in, and its session. */
export interface StartDoc {
  pane: PaneRef
  session: Pick<Session, 'id' | 'agent'>
  dir: string
}

/** `jump --json`: the pane a tmux client of its server shows now, and that client. */
export interface JumpDoc {
  pane: Pane
  client: string
}

/** `start --resume --json`: the pane where the agent's own picker of conversations shows. */
export interface ResumeDoc {
  pane: PaneRef
  dir: string
  resume: true
}

/** The agents `start` runs by name. */
export const startable = ['claude', 'codex', 'pi', 'omp', 'agy'] as const

/** The keys the page's bar presses, by tmux's names. */
export type Key =
  | 'Enter'
  | 'Escape'
  | 'Tab'
  | 'BTab'
  | 'Up'
  | 'Down'
  | 'Left'
  | 'Right'
  | 'S-Left'
  | 'S-Right'
  | 'Space'
  | 'BSpace'
  | 'C-c'
  | 'y'
  | 'n'
  | '0'
  | '1'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'

export type Action =
  | { verb: 'send'; target: string; text: string }
  | { verb: 'interrupt'; target: string }
  | {
      verb: 'answer'
      target: string
      request: string
      decision: 'allow' | 'deny'
      message?: string
      answers?: Record<string, string>
    }
  | {
      verb: 'start'
      agent?: (typeof startable)[number]
      template?: string
      dir: string
      worktree?: string
      text?: string
      resume?: boolean
    }
  | { verb: 'keys'; target: string; screen: string; keys: string[]; text?: string }
  | { verb: 'jump'; target: string }

/** A keys action's result: what the pane shows once they were typed, where tmag reads it. */
export interface KeysDoc {
  read?: ScreenDoc
}

/** The error document of tmag/http/v2 and of tmag/v2's refusals. */
export interface ErrorDoc {
  error: { code: string; message: string }
  /** A start whose agent started and whose prompt then failed: its session. */
  started?: Pick<Session, 'id' | 'agent'>
  /** A start whose agent showed no session in time: the pane it waits in. */
  pane?: PaneRef
}
