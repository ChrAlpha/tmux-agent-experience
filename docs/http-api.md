# tmag HTTP contract: tmag/http/v2

This contract is independent of client UI and release cadence. Paths start with
`/v2/`; responses carry `Tmag-API-Schema: tmag/http/v2`. Before tmag 1.0, a
release may change or remove a route or field under the same path and schema;
a client names the tmag release it needs and checks `/v2/info`'s `version`.
From 1.0, a breaking HTTP change requires a new path/schema version. State and
CLI operation documents keep their own `schema: tmag/v2`.

## Admission and deployment

Serve binds loopback. A remote deployment provides encrypted transport and an
explicit allowed Host (`--host`, repeatable: a host name or IP address, with
its port when present). Browser requests must match the listener's origin
(scheme, host and port) or an allowed `--origin`. Hosts and origins are
compared as a browser writes them: lower case, an IP address in its shortest
form; a Host keeps the port it carries, and an origin drops its scheme's
default port and a trailing slash. A TLS-terminating reverse proxy lists its
public HTTPS origin explicitly. CORS permits
Authorization, Content-Type and Last-Event-ID for GET/POST/OPTIONS. CORS and Host
checks are browser/deployment restrictions, not proof of the owner.

Serve may also give a page: with `--page DIR`, an absolute directory that
holds an `index.html`, every GET or HEAD of a path outside `/v2/` is a file
of DIR, `/` its `index.html`, given without a credential to whoever the Host
and Origin checks admit, as the file is when asked, so a page unpacked again
in DIR is the next load's. A path that names no regular file in DIR, a
directory, a symbolic link out of DIR or a name that starts with `.` among
them, is 404, and another method 405. A client release unpacked in DIR is
then served on the API's own origin, by serve alone.

Every data request carries `Authorization: Bearer <token>`. All credentials
represent the owner, with the same authority and all the common operation gates.
Local `tmag auth` management issues invitations or revokes credentials, and so
does a credential through `/v2/credentials`; proven agent tools are refused
credential mutations and retain agent authority.
Bearer tokens and pairing codes are secrets; clients protect them in transit
and storage. Tokens are delivered only at issuance and are never put in URLs.

- Missing, expired or revoked credential: 401 with a Bearer challenge.
- Disallowed host or origin: 403 `forbidden`, whose message says which.
- A credential to revoke that the store does not hold: 404 `not_found`.
- Unreadable authorization store: 503, distinct from invalid credentials.
- Body errors: 400; a non-JSON content type: 415.
- Control refusal: 409, with the original `tmag/v2` refusal code.
- Local command usage: 400; timeout: 504; other command error: 422, whose
  code says what a client can tell apart: `records_unavailable`,
  `not_found`, `no_reply`, `no_patch`, `no_base`, `no_repository` (a
  directory in no git repository), `ambiguous`, `ended`, or `error`. A
  target that names a pane is `not_found` only once its tmux server listed
  its panes without it: one of a server that did not list them, as one too
  slow to answer does, is an `error`, after which nothing was done.
- A local runner returning no valid JSON: 502.

HTTP-layer errors have `{schema:"tmag/http/v2",error:{code,message}}`.
Successful commands and command failures preserve their `tmag/v2` documents.

## Resources

| Method/path | Input | Result |
| --- | --- | --- |
| GET /v2/info | none | HTTP schema, state schema, binary version, stable instance id, `keys`, every key a keys action presses (the named keys, then each printable ASCII character but space, `!` to `~`), and `notify`: true when serve's tmux server tells the person of alerts away from the terminal, its `@tmag-notify` set and its `@tmag-alert` naming an alert, false when it does not, and absent when serve could not read those options; never the command, which may hold a secret |
| GET /v2/list | optional calls=1 | `list --json`; with calls=1, `list --json --calls`: each session also carries `calls`, the tool calls it runs as inspect gives them, an empty array when none, and `title`, what its first pane's title says it works on, as inspect gives it, and the document `at`, when tmag read them: no event reports them, so a client reads them here for every session at once |
| GET /v2/inspect | target | `inspect --json`; for a session, `calls` lists the tool calls it runs, oldest first, each its `tool`, the subagent that called it as `agent`, and `since`, when tmag saw it start: no event reports them, so a client reads them here |
| GET /v2/request | target, request | `request --json`: what an open request asks, relayed live and never stored (tool and input, or an in-turn Pi TUI `confirm`/`select`/`input` dialog over its verified inbox) |
| GET /v2/changes | target or dir, optional file and base | `changes --json`: what the agent's directory, or with dir (an absolute directory in its shortest form, read whether or not a session runs there) that directory, changed against HEAD, or, with base (a branch, tag or commit), since its history left base's: each file with its status against HEAD and in `since` how it differs from the base, and the commits made since; or one file's patch, which with base names in `base` the ref and the commit it compared with, as the list does |
| GET /v2/dirs | optional dir | `dirs --json`: without dir, the home directory, the directories sessions ran in lately with their repositories, the agents this computer has (`agents`, each a `name`, and in `resume` whether a start opens the agent's picker of the sessions to resume, those whose program is on the PATH serve runs with, which the windows it opens get, in the order claude, codex, pi, omp, agy, every one while that PATH has a relative entry, which a window looks up from the directory it opens in), and the start templates (`templates`, each a `name`, the `agent` its command runs, `missing: true` when the program its command names is not there, and in `resume` whether a start of it with resume opens that agent's picker, which needs the template's program, not the agent's on the PATH); with an absolute dir in its shortest form, its subdirectories and its repository |
| GET /v2/read | target and one of last=1, lines=1..2000, turns=1..20 (optionally with before, a turn's id) or turn | `read --json`; with lines, `ansi`, `cursor` (`x,y`, a cell of the pane counted from 0,0 at its top left), `width` and `height` (the pane's size in cells) show the screen, and `screen` names it for keys. A line the pane wrapped comes as one, longer than `width`: a client draws the pane by wrapping it at `width`. `title`, when the agent's pane title names its work, is that title as `inspect` gives it, read in the same shot and no part of `screen`. With turns, the last turns, or with before the turns before the turn of that `id`, oldest first, and `earlier`, true when the transcript holds a turn before the first of them, absent for a declared agent, whose turns its inbox gives and which refuses before as `unsupported`; before names a turn the transcript does not hold: `not_found`. Each turn has its `id`, its `prompts` in the order it was given them, each its `text`, `from` when another than the person gave it and, where the transcript gives it, `at`, when it was given, and its `reply` (`""` while it runs and when it ended without one), each text within 16 KiB, `cut: true` when tmag cut the reply to that bound, where the transcript gives times `since` and `until`, when its first line and its last as far as written were written, and `updates`, what the agent wrote on its way other than its reply, oldest first, each its `text` and, where the transcript gives it, `at`: the last 20, each within 2 KiB, `cut: true` on one tmag cut to that bound, after `earlier_updates` left out. turn, a turn's `id` as turns gives it, gives that turn whole, any the transcript holds or one of a declared agent's last 20, nothing of it cut and every update, a running one as far as the agent wrote it, as the one turn of `turns`, and is `not_found` when it holds none of that id; last=1 gives a session's last reply whole once its main agent ended that turn, whatever background work runs on, as `text`, with its turn's id as `turn` |
| GET /v2/watch | optional since cursor, otherwise Last-Event-ID | event stream |
| POST /v2/act | JSON action | send, interrupt, answer, start, keys or jump result |
| POST /v2/pair | JSON `{code}`; no bearer needed | `{schema,credential:{id,label,created,expires?,paired_by?,token}}` |
| GET /v2/credentials | none | `{schema,instance,credentials:[{id,label,created,expires?,paired_by?}]}`, as `auth list --json` lists them |
| POST /v2/credentials/pair | JSON `{label}` | `{schema,pairing:{code,expires}}`: an invitation, as `auth pair LABEL` makes, on behalf of the request's credential |
| POST /v2/credentials/revoke | JSON `{credential}` | `{schema,revoked,paired}`: the credential revoked, the request's own included, and the ids of those revoked with it, an array, empty when none |

A successful action returns its `tmag/v2` CLI document, whose `schema` names the
contract and whose `seq` is the sequence number at which tmag logged the action,
or, for a resume, which logs nothing, the last one logged before its window
opened.
A delivery carries `session`, `pane` and the channel in `via`, a start
carries `session`, `pane` and the directory in `dir`, and a resume carries
`resume: true`, `pane` and `dir`, and no session. A jump, which changes no
session and logs nothing, carries the `pane` it shows and the `client`
that shows it, and no `seq`. Lists and watch snapshots
also carry `schema` and `seq`, so clients use the verb's fields to recognize its
receipt.
Actions contain `verb` and `target`. A send carries `text`; an answer carries
`request` and `decision` (`allow` confirms, `deny` declines or cancels), with
optional `message` (Claude Code refusal text on `deny`; Pi and Codex take
none) and `answers` (on `allow`, mapping question text to label for Claude
Code, or the exact prompt title to chosen option label or input text for Pi
`select` and `input`). Pi's in-turn `confirm`, `select` and `input` dialogs
travel over its verified inbox with no content stored, expire on local close
or timeout, and leave `custom` and `editor` dialogs local only; `@tmag-answer`
continues to govern who may answer. A send starts a turn on an idle session,
delivers while working only when the agent serves an inbox (Claude Code, Pi,
oh-my-pi) or the Codex daemon, and refuses a busy Antigravity CLI or
pane-bound Codex session, which has no inbox and must wait for `idle`. A
person's or an owner's prompt carries no sender line.
Unknown body fields are rejected.
A start carries no target but `agent` (claude, codex, pi, omp or agy) or
`template` (a name the person set as `@tmag-start-NAME`), an absolute `dir`,
and optionally `worktree` (a branch) and `text`: it opens the agent's window
beside serve's, waits until it shows its session, and delivers `text` as a
send does. A start whose program the window would not find, looking a
relative entry of the PATH up from `dir` as its shell does, is refused as
usage before any window opens: an agent `dirs` does not list, a template it
marks `missing`, or one only such an entry would hold that `dir` lacks; in
a `worktree`, whose directory tmag may yet add, such an entry counts as
holding it. A start waits at most twenty seconds for its agent to show its
session, where `tmag start` waits two minutes by default;
one that shows none by then fails as a timeout (504) with `pane`, the pane
its window keeps, beside the error: a read with lines and keys reach it
there, where a trust dialog or a login holds the agent. On Antigravity CLI
1.6.4, `--server` cannot prove a pane; a `@tmag-start-NAME` template with
`--no-server` avoids that. Once the session
shows, `text` has the rest of the operation's bound. One whose window closes
before its session shows, as an agent that exits at once closes it, fails
saying so, and so does one whose pane tmux keeps, dead, while
`remain-on-exit` is on, as soon as it is dead, with the exit status tmux
gives.
A start with `resume: true` and no `text` or `worktree` opens the agent's
own picker of the sessions it ran in `dir` instead (`claude --resume`,
`codex resume`, `pi --resume`, `omp --resume`, after a template's options;
Antigravity CLI has none, so `resume` is false for agy and such a start is
refused as usage), and returns once the window opens, as a resume's receipt. The person picks
a session there, through a read with lines and keys, and the session shows
as one started in a pane does, from its first hook: Claude Code, Pi and
oh-my-pi once picked, Codex from the first prompt after.
A jump carries `target`: tmux switches the client of the pane's server the
person used last to the pane that shows the session the target names, or to
the pane it names, as attachments prove them; one whose server has no client
attached is `not_found`.
Keys carry `target`, `screen` (as a read with lines gave it), and
`keys` (Enter, Escape, Tab, BTab, Up, Down, Left, Right, S-Left, S-Right,
Home, End, PPage, NPage, Space, BSpace, DC, C-c, C-d, C-a, C-e, C-u, C-w,
C-l, and any one printable ASCII character but space, as info's `keys`
lists them) after an optional `text`. They are typed only once a shot of
the pane right before matches that screen. While Codex shows a queued
question, its Working clock, the pulsing dot beside it and the position
of the hidden cursor that draws them can change without changing
`screen`. The question, the highlight and any visible cursor still count.
The result carries `read`, the screen the keys made,
as a read with as many lines gives it, without `pane`: the first shot that
differs from `screen`, taken within 75 ms of typing, or the last shot then.
Its `screen` is what the next keys types on; nothing holds the pane
meanwhile, so what the agent draws later is another screen. `read` is
absent when no shot came within those 75 ms, or one failed, as when the
keys closed the pane.
There is no machine selector, command string, sender identity or arbitrary shell.
Bodies are limited to 1 MiB and ten seconds to read; a connection has ten
seconds to send a request's header and closes after five idle minutes between
requests. Control authority is
revalidated after the complete body and verb are checked; a stalled upload
cannot retain revoked or expired authority. Targets after the CLI's `--` remain literal.

A local `tmag auth pair LABEL` invitation expires after ten minutes and can be
redeemed once. Its optional `--ttl` controls the issued credential's lifetime.
There is one invitation at a time: a new one replaces it. One that
`/v2/credentials/pair` makes pairs the device that redeems it by the request's
credential, as `paired_by` names it; its credential lives as long as that
one, until revoked.
Revoking a credential revokes those it paired, and those they paired, and its
open invitation, so a device whose token was taken keeps none of what that
token paired. Invalid, consumed or expired invitations, and those whose
credential is no longer admitted, return 403 `pairing`. Issuance returns
the secret exactly once; listing returns only metadata. CLI issuance/listing
use the `tmag/v2` CLI envelope; the HTTP credential envelopes are HTTP v2.
The store checks, under its lock, that a credential that pairs or revokes is
still admitted.

## Streaming and cancellation

SSE `event: doc` carries exactly one unchanged `tmag/v2` watch document in data.
Snapshot and event frames also carry an SSE id equal to their sequence number.
Pane-list frames do not advance the cursor. `event: ping` with data `1` is a
keepalive, not state. Concurrent subscriptions share one local watch, which
the first starts on its cursor. Reconnect with the last snapshot/event cursor:
a subscription that starts the watch replays the events after it when the log
still holds every one of them; one that joins a running watch replays them from
the events serve kept since the watch's last snapshot, at most 512, followed by
the latest pane list. Either otherwise starts with a fresh snapshot. A cursor
of `0` is no cursor, so reconnecting with it starts with a snapshot. A running
subscription likewise
sends a fresh snapshot whenever it cannot vouch that it sent every event since
the last, because events rotated away or the log was recreated. Each snapshot
replaces both sessions and panes, including when either is empty. Events
report a session in full, so clients tolerate events they already applied,
including those a snapshot already shows; a snapshot is not an atomic view
across sessions and panes.

Disconnecting ends that subscription; the local watch stops when the last
subscription ends. Every second, serve
checks the persisted authorization store: revocation, expiry or a failed check
ends the subscription, including when another process revoked the credential.
A store check is bounded to five seconds. Subsequent requests authenticate again.

An admitted control operation runs to completion, bounded to two minutes, of
which a start waits twenty seconds at most for its session, even if its
requester disconnects or its credential is subsequently revoked. Reads
cancel with the request. Server shutdown waits for admitted operations. A lost
response is an unknown outcome; clients reconcile state instead of automatically
retrying a control action. Subscriptions and content are never persisted by serve.

## Clients and recipes

tmag keeps remote access in this contract and `@tmag-notify`, with no native
app or daemon of its own. Clients maintained in this repository consume only
`tmag/http/v2`:

- **[`tmag-client`](../packages/client/README.md)** — static web page for
  phones, tablets and desktops served directly by `tmag serve --page` (pair
  with Tailscale Serve and ntfy). Shows turns, diffs with line comments,
  terminal screens, and permission/question/plan decisions.
- **[`tmag-telegram`](../packages/telegram/README.md)** — foreground
  private-chat Telegram bridge over `/v2/watch` and `/v2/act` for permission
  approvals, finished-turn summaries, short reply-to prompts and optional deep
  links into `tmag-client`.

### Stateless HTTP scripts (`curl`)

Issue a dedicated credential for a script or automation (revocable on its own
with `tmag auth revoke ID`):

```sh
TOKEN="$(tmag auth issue scripts)"
```

Pass the `Authorization` header to `curl` on stdin (`-H @-`) via the shell
builtin `printf` so the bearer token never appears in process arguments (`ps`).

List sessions currently waiting on a request (printing full session IDs so
parallel Codex sessions sharing their first eight characters stay distinct):

```sh
printf 'Authorization: Bearer %s\n' "$TOKEN" | curl -fsS -H @- \
  http://127.0.0.1:7777/v2/list \
  | jq -r '.sessions[] | select(.state == "blocked") | "\(.id) \(.agent) \(.requests[0].kind // .kind)"'
```

Send a prompt to a session (accepts a unique session id prefix, window name or
pane), or start a fresh agent in a directory:

```sh
printf 'Authorization: Bearer %s\n' "$TOKEN" | curl -fsS -X POST http://127.0.0.1:7777/v2/act \
  -H @- \
  -H "Content-Type: application/json" \
  -d '{"verb":"send","target":"api","text":"Run the unit tests and report any failure"}'
```

```sh
printf 'Authorization: Bearer %s\n' "$TOKEN" | curl -fsS -X POST http://127.0.0.1:7777/v2/act \
  -H @- \
  -H "Content-Type: application/json" \
  -d '{"verb":"start","agent":"codex","dir":"/home/you/src/api","text":"Review HEAD and list risky changes"}'
```

### iOS Shortcuts (voice or text dispatch over Tailscale)

No app or resident bridge is needed to send a quick voice prompt from your
phone while `tmag serve` is exposed over Tailscale Serve:

1. On your computer, issue a token: `tmag auth issue ios-shortcuts`.
2. In the Shortcuts app, create a shortcut with two actions:
   - **Dictate Text** (or **Ask for Input**).
   - **Get Contents of URL**:
     - URL: `https://box.tail1234.ts.net/v2/act`
     - Method: `POST`
     - Headers: `Authorization` = `Bearer <TOKEN>`, `Content-Type` = `application/json`
     - Request Body (`JSON`): `{"verb": "send", "target": "api", "text": "<Dictated Text>"}`
       (or `"verb": "start"` with `"agent"` and `"dir"` to launch a new agent).
3. For a quick blocked-count shortcut:
   - **Get Contents of URL**: `GET https://box.tail1234.ts.net/v2/list` with
     the `Authorization: Bearer <TOKEN>` header.
   - **Get Dictionary Value** for `sessions` from the response.
   - **Set Variable** `Blocked` to `0`, then **Repeat with Each** item in
     `sessions`: **Get Dictionary Value** for `state` from `Repeat Item`;
     **If** `state` is `blocked`, increment `Blocked` (or append to a list and
     **Count** items).
   - **Show Result** `Blocked` (e.g., `<Blocked> blocked`, including `0`).

### Local menu bar or launcher (CLI directly)

On the same computer, tools such as SwiftBar, SketchyBar or Raycast do not
need `tmag serve` or a bearer token—call the `tmag` CLI directly:

```sh
PATH="$HOME/.tmux/plugins/tmux-agent-experience/bin:$PATH"
tmag list --json | jq -r '
  (.sessions | map(select(.state == "blocked")) | length) as $b |
  (.sessions | map(select(.state == "working")) | length) as $w |
  if $b > 0 then "\($b) blocked · \($w) working"
  elif $w > 0 then "\($w) working"
  else "tmag" end'
```

Bind a click action to switch your attached tmux client to the longest-waiting
agent (bare `tmag jump` without a target prints `server:%N` without switching):

```sh
target="$(tmag jump)" && tmag jump "$target"
```

Or bind `tmag jump <id>` to focus a specific session directly.
