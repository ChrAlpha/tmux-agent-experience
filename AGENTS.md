# AGENTS.md

Guidance for coding agents working in this repository. README.md and the
landing page in `site/` introduce the product; the GitHub Wiki holds user
guides and reference. This file describes how to change it without breaking
its promises.

## What this is

A tmux plugin that knows what coding agents in its panes are doing. Three
layers, in order of importance:

1. **The tmux plugin** (`tmag.tmux`, `scripts/`) is the product: installed with
   TPM, it keeps the `tmag` binary in its own directory and gives tmux users
   alerts, key bindings and status placeholders by default.
2. **Agent plugins** (`plugins/<host>/`), two for each of Claude Code,
   Codex, Pi, oh-my-pi and Antigravity CLI, beside tmag-flow's skill
   (`packages/flow`) for Claude Code, Codex and Antigravity CLI. `tmag` is the sensor: hooks
   that report state by calling `tmag hook` (in Pi and oh-my-pi, which have
   no hooks, an extension that runs it), and for Claude Code's permission
   prompts `tmag answer-hook`, which also carries a decision made with `tmag
   answer`.
   `tmag-peers` is what an agent knows of tmag: the `peers` skill, which
   describes to the model when and how to use tmag's verbs on other agents,
   and a launcher that runs the hooks' binary. Any other agent reports
   itself through the same `tmag hook`, under its own program's name, and
   serves its own inbox ([docs/declared-agents.md](docs/declared-agents.md),
   [ADR 0005](docs/adr/0005-agents-report-themselves.md)).
3. **The `tmag` binary** is the substrate: sessions and their state, which
   panes show them, the event log and a versioned JSON contract (`tmag/v2`)
   for agents, scripts and remote clients.

`packages/` holds products of their own built on those contracts
([ADR 0004](docs/adr/0004-one-repository.md)): `client`, a page for a phone
and a computer's window over `tmag/http/v2`, `telegram`, a foreground
private-chat Telegram bridge over `tmag/http/v2`, and `flow`, a runner of
plans written as code over the CLI. They reach tmag only as its contracts let
any client, and tmag imports nothing of them. Each keeps its promises,
commands and conventions in its own AGENTS.md; the invariants below are
tmag's.

## Invariants

Every change must keep these promises. Tests guard most of them; treat a
failing one as a design problem, not a test problem. How a package keeps a
promise is documented in the package, and changes with it.

- **tmux stays the entry point.** No daemon, no wrapper around agents,
  nothing resident outside tmux: `tmag serve` runs in a tmux window the
  person opens and ends with it, and `tmag start` opens a window for an
  agent and leaves it to tmux and the person. A command may connect to an
  agent's own service for its duration only.
- **Lean on tmux and the OS.** Truth lives in session records and pane
  options; tmag adds no journal, repair, admission or migration over what
  tmux, the kernel and an atomic rename give. A mechanism that guards tmag
  against itself needs a failure no smaller rule fixes.
- **Users only ever get released binaries.** The plugin installs the
  checksummed archive of its own version, never a build from source; a
  developer builds `bin/tmag` themselves (`go build -o bin/tmag ./cmd/tmag`).
- **The plugin owns one directory.** The binary lives in the plugin's
  `bin/`, found through `internal/binpath`; removing the plugin removes tmag,
  apart from its state directory.
- **Defaults are visible and switchable.** Every default has an option that
  turns it off, the agents' context included: `@tmag-peers off` makes `tmag
  setup` remove the plugin whose skill description is in every session.
- **The skill teaches the CLI as it is.** Every host ships the same `peers`
  text, naming only commands, flags, refusal codes and exit codes the binary
  has (`TestPeersSkillMatchesCLI`). What to do after a refusal or failure is
  the CLI's to say, in a `next:` line on stderr that claims no more about a
  delivery than tmag proved (`TestEveryRefusalSaysWhatNext`).
- **tmag writes who sent a prompt.** An agent's prompt gets a first line
  `query.Send` writes from the proven caller; a person's gets none, and no
  prompt or message given to tmag may start with `[tmag]`. A caller never
  names itself. A reply answers an ask tmag recorded as owed, and the one
  prompt tmag writes on its own account tells an asker that the session it
  asked ended without answering.
- **Hooks fail open.** `tmag hook` saves the session's record and event before
  it asks tmux anything, then exits 0, never writes stdout and finishes
  within `hook.Deadline`, also through the `tmag-peers` launcher; failures,
  and successes slower than `hook.SlowAfter`, go to `hook.log` as metadata.
  Pi's and oh-my-pi's extensions run it in the
  order of the events without holding up the agent; the only prompt they hand
  it is one a send wrote to their inbox. `answer-hook` exits 0 too and sets up
  within that deadline, then waits for a decision within its own hook
  timeout: it prints only a
  decision `tmag answer` delivered, and nothing on any failure, leaving the
  agent's dialog, on screen meanwhile, to decide.
- **No content is stored.** Payloads decode into `adapter.Payload`, which has
  no prompt, message or tool-input field, and tmag's extensions send none;
  records, events and alerts hold ids, states, paths and times. A prompt
  sent through an inbox is written to the agent's channel and kept nowhere.
  `answer-hook` keeps a tool input in memory only, Pi's extension keeps
  in-turn `confirm`/`select`/`input` dialog details in memory only and relays
  them over its verified inbox, and `read --last`, `read --turns` and
  `changes` print what they read and keep nothing.
- **What tmag accepts is bounded where it is read.** `adapter.Decode` bounds
  every field it keeps and records cap their lists, so state stays small
  whatever an agent sends. A new field comes with its bound.
- **State belongs to one process table.** The default state directory is the
  realm's (`proc.Realm`) under `$XDG_STATE_HOME/tmag/<layout>`, so containers
  sharing a home never end each other's sessions.
- **Records are the truth; the log tells what changed.** A change lands in
  its record or pane, then in the log, best effort; gap-free numbering lets
  a follower know what it missed and take a snapshot. Waits read records;
  hook contact is never logged alone and grants nothing.
- **A session's state never depends on a pane.** Hooks apply to the session
  wherever it runs, in daemons and background supervisors too.
- **A pane shows a session only on proof.** Process ancestry or the Codex
  `thread-id` title item, never `$TMUX_PANE`, names or directories;
  ambiguity is no attachment. A session's record lists every pane attached
  to it, whatever hooks, full passes and `uninstall --purge` do at once, so
  its hooks reach those panes without looking for them. A hook writes a pane
  only while tmux shows, in the write itself, that the attachment still
  holds there, its program still runs and a Codex title still shows the
  session, and never over a newer state. A tool hook asks tmux nothing when
  what panes show does not change. Bells, borders, the picker, the status
  line and `jump` show only proven attachments; anything else is `unknown`.
- **Control is gated.** `send`, `interrupt` and `answer` act only through a
  channel proven to reach the session, after checking the state they need
  again under the locks they need; an inbox is proven when its listener is
  the agent process that named it. `send` delivers while working when the
  agent serves an inbox or daemon (agents without one, such as Antigravity CLI
  and pane-bound Codex, take no busy delivery and must wait for `idle`), and
  `--wait` keeps today's idle gate. `internal/driver` alone picks
  the channel from the agent, runtime, caller and response mode. `keys` is
  the person's own typing, refused to agents, typed only once tmag checked,
  right before, that the pane shows the screen the person read.
- **Callers are proven too.** Who runs a verb comes from process ancestry
  (`query.Caller`), never from a variable alone, and every control event
  records it: an agent tmag knows by its program, a declared agent by the
  host its hooks proved, and a program `@tmag-agents` names by its name. An
  agent never acts on its own session, and answers for the person only when
  `@tmag-answer` is `agents`.
- **A declared agent is what its process proves.** `tmag hook PROGRAM`
  counts only under a process that runs PROGRAM, with no agent tmag knows
  nearer; from then on the agent is that process, never its program's name,
  and its session stays with that process while it runs.
  Nothing a declared agent reports grants anything: tmag keeps no permission
  class or transcript for it, and gives it prompts and interrupts through
  its inbox alone.
- **Locks.** A session changes under its lock, a pane under its own; whoever
  takes both takes the pane's first. Each change is decided again under the
  lock and logged before it is released.
- **The HTTP API is local and owner-authorized.** `tmag serve` exposes one
  instance through `tmag/http/v2`. Each request proves a bearer credential;
  no request field, flag or variable can claim an owner or agent identity,
  and owner authority keeps every gate.
- **Authorization survives realms.** `TMAG_AUTH_DIR` (default
  `$XDG_STATE_HOME/tmag/auth`) keeps credentials as digests and metadata;
  each is revocable, with those it paired, and invitations expire and
  redeem once.
- **Nothing edits user configuration.** Install and uninstall go through each
  host's own mechanism (`claude plugin`, `codex plugin`, `pi install`,
  `omp plugin`, `agy plugin`, TPM).
- **Before 1.0, a release may break what came before.** A minor release may
  change or remove any CLI flag, JSON field or HTTP route, and what one
  means, under the same schema names (`tmag/v2`, `tmag/http/v2`) and `/v2/`.
  A package names the tmag release it needs and refuses an older one, and
  keeps no code for one. Two things survive an update: what tmag and a
  running agent's plugin or extension exchange (`tmag hook`, `tmag
  answer-hook`, the inbox), until the agent restarts, and the credentials
  store. From 1.0, changing a field's meaning or removing one renames the
  schema.

## Layout

| Path | Role |
| --- | --- |
| `tmag.tmux` | TPM entry: binary install, options, key bindings, placeholders |
| `scripts/install.sh` | Installs the matching released binary into `bin/`, checksum verified |
| `scripts/tmag` | Runs the plugin's binary, for key bindings and status jobs |
| `cmd/tmag` | Entry point |
| `internal/cli` | Commands, flags, output, exit codes |
| `internal/hook` | One hook invocation: apply to the session, attach on proof, update panes, alert, log |
| `internal/notify` | An alert's variables, `@tmag-notify` run detached within a time limit, and the detached `notify --ended` that settles what a session's end leaves |
| `internal/auth` | Persistent owner credentials, one-use invitations and revocation |
| `internal/serve` | Local HTTP/SSE contract, admission and allowlisted in-process CLI operations |
| `internal/adapter` | Hook payload → state transition, per agent, and for declared agents in the vocabulary hooks share |
| `internal/session` | Session records, the state machine, the per-session file store and lock |
| `internal/attach` | Clients, attachments and their evidence, the `@tmag_*` pane projection, reconciliation |
| `internal/query` | list / send / reply / wait / start / snapshot over sessions and panes; the control verbs' gates; what agents' asks owe, and the bounds on waits and on passing work on |
| `internal/driver` | Which channel (pane, service, hook, inbox) carries each verb for each agent and runtime |
| `internal/codexsvc` | One-command client of the Codex daemon's control socket (JSON-RPC over WebSocket) |
| `internal/inbox` | The socket a session's agent serves for messages, interrupts and Pi in-turn dialog requests/answers: dial, proof, Claude Code's envelope and the extension framing, with a declared agent's turns |
| `internal/answer` | The answer hook's socket, under `/tmp/tmag-<uid>`, its protocol, and the decision it prints for Claude Code |
| `internal/transcript` | A session's turns, their prompts, what the agent wrote on its way (updates), their replies and when they ran, read backward from Claude Code's JSONL transcript, Codex's rollout, Pi's session file or Antigravity CLI's transcript, from its end or before a turn named by its id |
| `internal/eventlog` | Append-only, sequence-numbered event log, and tails that know when they missed events |
| `internal/fswatch` | Wakes watch and wait on the kernel's word (inotify and pidfd on Linux, kqueue on macOS), polling where it cannot tell |
| `internal/tmux` | tmux CLI wrapper; sanitises every free-text field |
| `internal/proc` | Process table, agent clients and services, hook hosts, declared agents' programs |
| `internal/lockfile` | flock bounded by a context, and the fixed pools of pane and session locks |
| `internal/binpath` | Where hooks look for the binary; the hook command and the agents' launcher |
| `internal/e2e` | End-to-end tests with real tmux and a fake agent |
| `plugins/<host>/tmag` | Agent plugins: hooks for Claude Code, Codex and Antigravity CLI, where Claude's `PermissionRequest` runs `tmag answer-hook`; for Pi and oh-my-pi a package whose extension runs `tmag hook` and serves the session's inbox, with interrupts and in-turn `confirm`/`select`/`input` dialog requests/answers for Pi |
| `plugins/<host>/tmag-peers` | The `peers` skill and the `tmag` launcher (`bin/` in Claude Code, which puts it on `PATH`; the skill's `scripts/` elsewhere) |
| `plugins/{claude,codex,agy}/tmag-flow` | tmag-flow's `flow` skill, which `packages/flow` keeps; `tmag setup` installs it nowhere |
| `.claude-plugin/`, `.agents/plugins/` | Marketplace manifests |
| `SKILL.md` | Install and update procedure that agents follow from its raw URL |
| `site/` | The landing page, in English and `zh-CN/`: static files that `.github/workflows/pages.yml` publishes from each release |
| `packages/` | The pnpm workspace of `client`, `flow` and `telegram`, which release on tags of their own (`client/v*`, `flow/v*`), never as the latest release |

## Commands

```sh
go build ./...
go test ./...                 # unit + e2e; e2e needs tmux >= 3.2 and skips without it
go test -race ./...
golangci-lint run             # v2, config in .golangci.yml
shellcheck tmag.tmux scripts/install.sh scripts/tmag plugins/claude/tmag-peers/bin/tmag plugins/*/tmag-peers/skills/peers/scripts/tmag
govulncheck ./...
claude plugin validate .      # marketplace and plugin manifests
# The tests a change touches as the stress run meets them: two CPUs, and a
# $TMPDIR as long for a socket's path as macOS's, as on CI's Linux runners
TMPDIR=$(mktemp -d /tmp/tmag-tmpdir-XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX) taskset -c 0,1 go test -race -count=3 -run 'TestA|TestB' ./...
gh workflow run stress.yml --ref BRANCH -f run='^TestA$' -f count=20   # the same on every platform
```

## Conventions

- Go 1.25 or later is required (`sync.WaitGroup.Go`); CI and releases select
  the latest stable patched toolchain, independently of the module minimum.
- Go standard library only. A dependency needs a reason that outweighs one more
  thing to audit in a binary every agent hook runs.
- tmux baseline is 3.2; Linux and macOS. Read the process table through
  `internal/proc` (Linux `/proc`, otherwise `ps`).
- tmux formats: wrap free-text fields with `clean()` in `internal/tmux`.
  POSIX classes like `[[:cntrl:]]` break inside formats because tmux splits on
  `:`.
- Every operation that may run on a hook path takes a `context.Context` and
  respects its deadline.
- What the state directory holds is its layout (`eventlog.Layout`). A change
  to it renames the layout, which gives it a default directory of its own:
  tmag never reads or migrates another layout's state. An optional record
  field an older tmag ignores, and drops when it rewrites a record, is not a
  layout change: the next hook writes again what hooks keep, and what a verb
  wrote once, such as an obligation or the session that started another, is
  lost only to a downgrade.
- The version lives in `internal/version/version.go` and the manifests of
  tmag's ten plugins; `TestManifestVersions` keeps them equal.
- The launchers are `binpath.Launcher()`, the other copies of the skill are
  the Claude copy, and oh-my-pi's `report.ts` is Pi's; tests compare them
  byte for byte, so change the generator or the first copy and copy it
  over. The extensions run `binpath.HookCommand`, which a test checks.
- Claude Code's and Codex's plugins stay under `plugins/claude` and
  `plugins/codex`: marketplaces added by `tmag setup` check out only those
  paths. Pi and oh-my-pi install `plugins/pi` and `plugins/omp` by path from
  the tmux plugin's directory, so a package matches the binary it runs;
  Antigravity CLI copies `plugins/agy`'s from there, and `tmag setup` copies
  them again when their version is not the binary's.
- Install and update steps live in `SKILL.md` (for agents) and the GitHub Wiki's
  Installation and Updates page (for people), with a quick start in README.md
  and onboarding and best practices on the landing page. Keep them consistent,
  and run every command you write there: they are executed verbatim by someone
  else. Wiki pages live in the separate `tmux-agent-experience.wiki.git`
  repository.
- The landing page is HTML, CSS and a script that only enhances it: no build
  step, and no request beyond its own files. Like the skill, it names only
  commands, flags, options and keys tmag has, shows output as tmag prints it,
  and repeats README's install prompt (`TestSiteTeachesTmagAsItIs`); its tmux
  picture follows tmux's own status line and `tmag jump`'s order.
- Commits follow Conventional Commits. Code comments and canonical docs are in
  English. Localized README, Wiki and landing pages follow the English source;
  preserve commands, flags, JSON fields and output examples (a landing page's
  code differs only in its comments), and keep language links and translated
  instructions consistent when updating their source.

## Testing

- Unit tests build worlds from `proc.NewTable` and literal `tmux.Pane`s;
  only `internal/attach`'s tests of the guarded pane update start a tmux
  server, and skip without one.
- Tests run tmag as a person from outside the test's process tree
  (`harness.tmag`), and as an agent from a fake agent's tool.
- E2E tests start private servers (`tmux -L e2e` under a temporary
  `TMUX_TMPDIR`) and run `internal/e2e/fakeagent` installed as `claude`,
  `claude.exe` (as Claude Code's npm package runs), `codex`, `pi`, `omp`,
  `agy`, `acme` and `zeta`, first on `PATH`, so process names and
  `pane_current_command` match real agents and no agent's name reaches the
  developer's own, in a window opened
  from a pane either: tmux gives it the `PATH` of the client that asks; a
  last argument that is no option is its first prompt, as `codex TASK`
  takes one, but `--resume` (`resume` as `codex`) opens a resume picker;
  as `pi` and `omp` it reports what tmag's extensions report; as `agy` it
  is Antigravity CLI, which takes its first prompt with `-i TEXT` and opens
  no picker: camelCase payloads, a conversation's start reported only at
  its first prompt (none when `--conversation ID` or `-c` resumes one),
  executions from `PreInvocation` to `Stop` named by `initialNumSteps`,
  `transcript_full.jsonl` steps under `.gemini/antigravity-cli/brain/` in
  its working directory, nothing reported of `/quit` or of Escape, which
  writes a `CANCELED` step and leaves what was typed meanwhile unsent
  (`draft LINE`), `-p TEXT` run for a program, printing the reply and
  exiting as the turn ends, and the prompt `subagent` starting a subagent
  under a conversation and transcript of its own that runs on after the
  turn until `/end`, whose message then starts a turn; as `acme`
  it is a declared agent, reporting with Codex's event names and answering
  a turns request from its inbox, while as `zeta`, without `FAKE_HOOKS`, it
  is an agent that reports nothing. Run
  as `codex app-server …` it is a Codex daemon outside every pane that runs
  hooks for any thread and serves a control socket under `CODEX_HOME`
  (`internal/codexsvc/svctest` is its server end), replaying the approvals a
  `PermissionRequest` leaves to its clients. `FAKE_KEYS=1` makes the
  interactive fake read keys like a TUI, so Escape interrupts its turn;
  `FAKE_ANSWER=1` makes it open permission dialogs as Claude Code does, with
  `tmag answer-hook` waiting beside each: `block` asks about a Bash call,
  `block2` about two reads at once, as parallel calls ask, `ask` asks a
  question, and `plan` asks to approve a plan, as plan mode does.
  `FAKE_TASK_TITLE=1` makes the fake Claude Code title its pane as Claude
  Code does in tmux, its first prompt's first words standing for the
  summary Claude Code has a model write. `FAKE_INBOX=1` makes it serve the
  session's inbox: Claude Code's envelope, whose sender it records, and which
  while a turn runs it writes to its transcript as Claude Code does, or Pi's
  and oh-my-pi's extension framing. With `FAKE_STEER=1` an incoming
  message starts another user entry before the run settles. An interrupt
  request stops a working Pi
  turn, and oh-my-pi's extension refuses it as unsupported. Like the agents
  it turns on bracketed paste, so a pasted prompt is one prompt, and ends
  each turn with the reply `answered: LINE` written to the transcript its
  hooks name, in the agent's format, each line with its time. A prompt
  `tmag ARGS`, or one whose last line is, typed or through its inbox, or a
  `{"tool":[…]}` line given to the daemon, runs tmag as the agent's tool,
  so tmag sees an agent calling, a peer's prompt under tmag's first line
  included; `/pretool` runs one PreToolUse event, for hook-cost tests,
  `sleep`, alone or followed by words (or on a peer prompt's last line),
  starts a turn that only `/end` or an interrupt ends before a minute is
  up, for tests that act while a turn runs, the words written as it starts
  as an update, a message on its way that calls a tool (a declared agent
  holds it with its turn), `/say WORDS` typed while a turn runs writes
  another, `background` (as `claude` only), alone or followed by words
  (or on a peer prompt's last line), starts a turn that writes the words
  as an update, starts a subagent and ends with its reply while the
  subagent runs on, each Stop listing it in `background_tasks` until
  `/done`, typed while no turn runs, ends it, and `/quit` ends an idle
  agent and its session, as the agents' own does. The same binary
  answers `--version` and `plugin …` as a fake host CLI. Plugin tests lay
  out a TPM directory and serve a local release over `file://`.
- `TestExtensionsReport` runs Pi's and oh-my-pi's extensions on Node.js 22.6
  or later, which strips TypeScript types (skipped without it), through each
  host's events against a fake host, and reads what they ran `tmag hook`
  with. It also sends messages to each extension's inbox, idle and working,
  interrupts Pi's working turn and refuses its idle one, checks that
  oh-my-pi's extension refuses an interrupt, and checks that each payload
  carries its path and that shutdown unlinks the socket.
- Control scenarios also run a `follower`: it rebuilds sessions and panes
  from `tmag watch` as the contract tells a client to, and `agrees` checks
  them against `tmag list --json` at the test's checkpoints. A change that
  makes a session differ without an event fails there, not on a phone.
- `tmag serve` is tested as `prefix + M-r` runs it: `serve --open` starts it
  in a window of the private server. Its tests exercise owner admission,
  independent credential revocation and common control gates. Every test
  that manages credentials sets `TMAG_AUTH_DIR` to its own temporary directory.
- `#()` status jobs run only for attached clients; to see the status line,
  attach one in a pseudo-terminal (`script -qfc 'tmux attach' file`) and read
  what it drew.
  Address panes as `e2e:%N`: a bare `%N` means the caller's own server.
- Never let a test or experiment touch the developer's tmux server: unset
  `TMUX`/`TMUX_PANE` and point `TMUX_TMPDIR` at a temporary directory.
- Platforms differ beneath a test. A socket's path holds 103 bytes on macOS,
  whose `$TMPDIR` takes 48 of them: put a test's sockets in
  `sockettest.Dir(t)`, never in `t.TempDir()`. On macOS a connection whose
  peer has closed has no peer pid and fails `shutdown` with `ENOTCONN`: a fake
  listener reads to EOF before it closes. A system program may choose what it
  does by the name it runs as, as Ubuntu's uutils coreutils do: a test that
  needs a process of a given name runs its own binary under that name.
- CI (`.github/workflows/test.yml`) runs the tests on Ubuntu 26.04 and macOS
  26, and on Ubuntu again with tmux 3.2a, which it builds.
  Its Linux tests get a `$TMPDIR` as long as macOS's for a socket's path. A
  failure is annotated at the line that raised it and summarized for its job,
  and a failed end-to-end test leaves its state directory, panes and process
  table in the job's `evidence-` artifact (`TMAG_E2E_EVIDENCE`). Each night
  `stress` runs every test five times, on Linux on two CPUs.
- A workstation's many CPUs hide races that a runner's four show. Before
  pushing, run the tests a change touches as the stress run meets them, with
  the commands above.

## Checking against real agents

Hook payloads and TUI behaviour change between agent releases. Before changing
an adapter, the Codex title rules or an inbox, observe the real thing:

- Claude Code: `claude --plugin-dir ./plugins/claude/tmag --setting-sources
  local --permission-mode default` inside a private tmux server, with
  `TMAG_STATE_DIR` and `TMUX_PLUGIN_MANAGER_PATH` pointing at scratch
  directories and a freshly built `tmag` in
  `$TMUX_PLUGIN_MANAGER_PATH/tmux-agent-experience/bin/`: hooks and the
  launcher look there before `PATH`, so an installed plugin's binary would
  run instead. This loads the plugin without installing it; add
  `--plugin-dir ./plugins/claude/tmag-peers` for the skill. Your own
  commands run below an agent's process when an agent runs them, so act as
  the person from outside its tree (`setsid -f`). An agent's shell tool may
  kill what its command leaves running, a tmux server too: keep the command
  that starts the private server running, in the background, for as long as
  the check takes. A hook exports `CLAUDE_CODE_MESSAGING_SOCKET`; `tmag send`
  writes Claude Code's cross-session envelope there and reads EOF. Check that
  the socket's peer is the session's process, that an idle session starts a
  turn, and that a working one reads it at its next step.
- Codex: `tmag` reads the `thread-id` title item of Codex 0.167 (the id's
  first 29 characters and `...`). Hooks load from a project's
  `.codex/hooks.json` once the project and its hooks are trusted; Codex writes
  both trusts into the user's `config.toml`, so remove those entries, and only
  those, afterwards. A daemon keeps the environment it started with: put
  `TMAG_STATE_DIR=… tmag hook codex` in the hook command, and expect its hooks
  not to see a tmux server under a private `TMUX_TMPDIR`. To imitate a
  daemon-run hook without Codex, start it outside every pane's process tree
  (`setsid -f sh -c 'tmag hook codex < payload'`). `codex --no-daemon` runs
  hooks in its own environment, so in the private server an installed `tmag`
  plugin's hooks run the scratch build, and the skill loads from the
  project's `.agents/skills/peers`, a copy of the Codex plugin's.
- Pi: `pi -e ./plugins/pi/tmag -e ./plugins/pi/tmag-peers` loads the
  packages without installing them; give it scratch `PI_CODING_AGENT_DIR`,
  `TMAG_STATE_DIR` and `TMUX_PLUGIN_MANAGER_PATH`. tmag reads the events of
  Pi 1.5.0's extensions. No credentials are needed for a turn: an extension
  in the scratch agent directory can register a provider whose
  `streamSimple` answers in process (`pi --provider NAME --model ID`).
- oh-my-pi: run its release binary (`omp`, Bun inside) with a scratch `HOME`
  (its configuration is `~/.omp`) and `omp plugin install ./plugins/omp/tmag`,
  which links the package. tmag reads oh-my-pi 18.18.6's events, which differ
  from Pi's; its subagents run the extension too. A local OpenAI-compatible
  server in `~/.omp/agent/models.yml` serves as its model. Started with
  `env -i`, keep `TMUX_TMPDIR` in its environment: its hooks would otherwise
  reconcile the developer's tmux server against the scratch state.
- Antigravity CLI: tmag reads agy 1.5.25's hooks. Copy
  `plugins/agy/tmag/hooks.json` to a scratch workspace's `.agents/hooks.json`
  (or `agy plugin install ./plugins/agy/tmag` under a scratch `HOME`: plugin
  commands need no sign-in, turns need the person's) and start `agy` there in
  a private server whose global environment holds `TMAG_STATE_DIR` and
  `TMUX_PLUGIN_MANAGER_PATH`: hooks run as `sh -c` right under the agy
  process, in its environment, and a conversation's first prompt fires its
  `SessionStart`. agy records each workspace it trusts in
  `~/.gemini/antigravity-cli/settings.json` (`trustedWorkspaces`): remove
  that entry, and only that, afterwards. Its Auto mode runs tool commands in
  a sandbox with a process table of its own that hides most of the home
  directory: an agent's tmag runs through `run_command` with `BypassSandbox`,
  and one in the sandbox is refused. Escape, Ctrl+C and a denied permission
  fire no hook, and a permission dialog fires none while it waits. agy has no
  inbox and takes no busy delivery (prompts wait for `idle`). On agy 1.6.4,
  `--server` cannot prove a pane; a `@tmag-start-NAME` template with
  `--no-server` avoids that.
- Pi and oh-my-pi inboxes: the package's extension serves
  `/tmp/tmag-<uid>/inbox/<agent>-<pid>.sock`; `tmag send` reaches it with
  `sendUserMessage`, as `steer` in Pi and `aside` in oh-my-pi. Pi formats
  the sender line in user Markdown. In oh-my-pi verify agent attribution,
  user attribution for a person's message, and acknowledgement when the
  matching user entry arrives even if the response takes over five seconds.
  Both can record a second user entry before settling the first run.
  Check that `send --wait` still identifies the original entry.
  `tmag interrupt` reaches Pi's with an interrupt request that calls
  `ctx.abort()`; oh-my-pi keeps the pane. `tmag request` and `tmag answer`
  also reach Pi's verified inbox for in-turn TUI `confirm`, `select` and
  `input` dialogs with no content stored (`allow` confirms, `deny` declines or
  cancels; `select` and `input` use `--answers` JSON mapping the exact prompt
  title to option label or text on `allow`; Pi takes no refusal `--message`;
  local close or timeout expires the request; `custom` and `editor` dialogs
  stay local only; `@tmag-answer` still governs who may answer). Check that
  each payload names the socket, that its peer is the agent process, and that
  a stale session is refused while an idle Pi session refuses with `idle`.
- Transcripts: `internal/transcript` reads Claude Code 2.1.337's JSONL (a
  line per content block, each with its time and its message's `id`,
  `model` and `stop_reason`, a tool's result at times between two blocks of
  one message; the reply the text of a turn's last message when the model
  ended the turn with it, and the turn's updates the model's narration, a
  `thinking` block whose `signature` names it narration, which Claude Code
  shows as it shows text, and the text of each of its messages but the
  reply's, a subagent's (`isSidechain`) and Claude Code's own
  (`<synthetic>`) aside; every user entry, whatever it holds, belongs to
  the turn its `promptId`, the hooks' `prompt_id`, names; a prompt is a
  user entry with an `origin`, a peer message a meta entry whose
  `origin.kind` is `peer`, a message that arrives while a turn runs a
  `queued_command` attachment, and a paste the prompt box folded written
  between `pasted_content` tags), Codex 0.180's rollout (every event with
  its time and its `turn_id`: `task_started`, a `UserMessage` for user input
  or a `FunctionCallOutput` for a delegation, including steers, an
  `AgentMessage` item of the `commentary` phase for each update,
  and `task_complete` with `last_agent_message` or `turn_aborted`; an
  interrupted turn's items may complete inside the next turn), and Pi
  1.7.0's and oh-my-pi 18.18.6's session files (an entry per message, each
  with its time, a user message's entry id naming its turn, and an
  assistant message that calls a tool written with its `toolCall` blocks
  and the stop reason `toolUse`), and Antigravity CLI 1.5.25's
  `transcript_full.jsonl` (a line per step with its `step_index`, `type`,
  `status` and `created_at`; a turn is an execution, from a `USER_INPUT` or
  `SYSTEM_MESSAGE` step after the last one ended to a `PLANNER_RESPONSE`
  `DONE` without `tool_calls` or any `CANCELED` or `ERROR` step, named by
  its first `PreInvocation`'s `initialNumSteps`). In 1.6.7, Alt+M can
  insert input after a completed text response in the same execution.
  A noninitial invocation identifies the continuation step. Cross-root
  `send_message` can also issue hooks from a different process for a live
  conversation, whose original host and pane must stay put. Before changing it, run
  turns, one with a message on its way, and check that `tmag read ID --last`
  and the last of `tmag read ID --turns N` name the turn `tmag list --json`
  reports, and that `--json` gives its updates and times.
- Clean up afterwards: test threads (`codex delete --force <id>`), session
  transcripts, Pi's, oh-my-pi's and Antigravity CLI's scratch homes, scratch
  servers and directories.
