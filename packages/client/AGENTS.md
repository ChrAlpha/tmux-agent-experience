# AGENTS.md

This package is a page for a phone, and for a computer's window beside a
list of sessions: Preact components in TypeScript that Vite builds into
static files, which `tmag serve --page` serves beside its
API, or `tailscale serve`, or any server that also proxies `/v2/` to `tmag
serve`, serves as they are, with `/NAME/v2/` proxied to the `tmag serve` of
each other computer it works with. README.md says what it shows
and how to set it up.

## Promises

- **The page is its files.** No server code, and no request beyond its own
  origin: the Content-Security-Policy that `vite.config.ts` writes into the
  built page holds it to that. Every dependency runs with a credential that
  can make agents run commands on the owner's computer: one is added only for
  what the page cannot do well without it, and the list in `package.json`
  stays short.
- **It speaks one contract.** Only `tmag/http/v2`, as the repository's
  `docs/http-api.md` documents it, and the `tmag/v2` documents it relays;
  `src/contract.ts` types what the page reads of them. A field the contract
  does not name is not there; one it may omit is optional. A change the page
  needs from tmag is a change to that contract, in tmag and its
  documentation.
- **The watch is the truth.** `src/view.ts` rebuilds each computer's sessions
  and panes from its `/v2/watch` as the contract tells a client to, the rules
  of tmag's end-to-end follower (`internal/e2e`). A computer is one instance,
  which its `/v2/info` names, with its version: of a tmag older than `minimum`
  (`src/contract.ts`) the page shows nothing. What the page reads on demand
  (turns, a request, a screen) it reads again when an event reports that
  session; a session's last turn, for the lists and wherever another session
  names it, when its
  state or turn changes; a working session's turns, and its last turn,
  again once what its computer's sessions run says tmag heard from it
  later, as it does while its agent writes on its way to its reply; where agents may start, at each
  snapshot, as a session ends, and once a session runs in a directory it
  did not name; what the work tree of a place agents left
  changed, against HEAD for the list and since its base for its own page,
  as each shows the place, again once tmag names a later time a session ran
  there, and after a read that failed; a file's patch, a session's or a
  place's, as it shows, beside the list as its file comes near, and a
  session's again at each event that reports it while it is near; and what
  changes unreported on its own: what a computer's sessions
  run and say they work on, with when tmag last heard from them, in one list
  every fifteen seconds while the page shows and one of them works, kept
  apart from what the watch rebuilds; while it shows, a screen, with its
  agent's title, as it shows and under a turn that runs, every two seconds
  while the page's window has the focus, every six while it shows without
  it, and at once as it gets the focus back or shows again; and turns, or
  a session's last turn, every second, three times, while they lag what
  tmag reported, however many places show it. Every request but the watch
  has a deadline, a little over the time tmag serve takes at most to answer
  it (`src/api.ts`): a read past it failed, and a control action whose
  answer is lost, or does not come by then, is an unknown outcome: the page
  says so and never tries again by itself.
- **It counts only what tmag proves waits on the person.** The title, the
  icon, the status line's counts, the list's Needs you and its review, the
  heads-up and the way on to the next session count a
  session that asks something, and one that ended a turn the person has not
  seen, unless tmag says that turn answered an agent's ask and it did not
  fail (`src/attention.ts`). Its one guess, that a working session tmag has
  heard nothing from may wait on something tmag cannot see, shows as a
  mark and a muted word that say it is a guess, and is never counted or
  told.
- **What an agent wrote stays text.** Components render strings as text,
  a screen's in the colours its SGR escapes name and no other escape, a
  patch's code in the runs `src/markdown.ts` colours it in. Only
  `src/ui/session/Markdown.tsx` sets HTML, from `src/markdown.ts`:
  markdown-it with raw HTML off, links to http and https only, no images,
  and every piece of a block of code escaped before it is coloured.
- **The page keeps its credentials, the topic of its alerts, drafts and what
  the person saw, nothing else.** A credential lives in the browser's
  storage, goes only in the `Authorization` header, and never in a URL or a
  log; the ntfy topic, made once, lives beside the credentials, and the
  lines that send each computer's alerts name it; drafts (a prompt, the
  first prompt of an agent to start, comments on a patch's lines with the
  line each quotes) live in the tab's storage; what the person saw is the
  turn each session last ended while the page showed it to them. Turns,
  requests, screens and directories are read when shown.
- **Out of scope, by decision:** push of its own (`@tmag-notify` and ntfy
  carry alerts). Changing that is the owner's decision, not an agent's.

## Layout

| Path | Role |
| --- | --- |
| `index.html`, `src/main.tsx` | The document, and what starts the page |
| `public/` | tmag's icon, as the landing page (`site/`) has it, with a mark for what asks and one for what only ended, and the PNG iOS needs of it |
| `vite.config.ts` | The build, its Content-Security-Policy, the `/v2/` proxy of `dev` and `preview`, and Vitest |
| `src/contract.ts` | The documents the page reads and writes |
| `src/api.ts` | Requests with their deadlines, pairing, and the event stream, at a computer's path |
| `src/view.ts` | The view rebuilt from watch documents, how a session reads, what the person saw, how sessions tie, the names their windows were given, and the step a working one is at |
| `src/turns.ts` | A session's turns as the page shows them, with those before its last read, read a page at a time or kept as they leave it, and what a turn says of its way to its reply: its updates and how long it took |
| `src/attention.ts` | What waits on the person and in what order, the icon that says so, the mark each session shows and how many of each there are, how a list's sessions follow those that started them, and the places agents left |
| `src/computer.ts` | A computer: its credential, its watch's lifecycle, what its sessions run while one works, what a session of it shows, what a place agents left holds, and the base the changes of either are compared with, the devices it admits, what the person saw of it |
| `src/route.ts` | The routes the address's hash names |
| `src/store.ts` | Signals the screens read across computers: the computers, pairing, the route, the way back and whether the person reviews what waits, and the inbox: what waits on the person, each project's sessions, and the places agents left |
| `src/places.ts` | Where a directory is: its project, branch and place in it; paths from `~`; a reply as a line of text, and a prompt without the line tmag writes over an agent's |
| `src/devices.ts` | The devices a computer admits: who paired whom, and what revoking one takes with it, in words |
| `src/agents.ts` | The agents tmag knows, their names, the command each quits on and whether it takes a note with a refusal |
| `src/requests.ts` | What a session asks, the input and extra fields to show, when approval is ready and when the page can no longer answer it |
| `src/start.ts` | What the start sheet offers on a computer before the person changes it, and what became of a start |
| `src/alerts.ts` | The lines that send a computer's alerts through ntfy, linking to the page, and the topic the browser keeps for them |
| `src/explain.ts` | What went wrong, and what became of an action, in the person's words |
| `src/markdown.ts` | Markdown to HTML that holds only Markdown's tags, and the runs a block of code is coloured in, a reply's or a patch's |
| `src/ansi.ts` | A terminal's SGR escapes read into runs of styled text |
| `src/patch.ts` | A file's patch read into numbered lines, and comments on them written as a prompt |
| `src/styles/` | Light and dark tokens for colours, type, spacing, radii, sizes, density and motion, the CSS layers, base styles and tests for their use |
| `src/ui/frame.ts` | What the page is drawn for: beside a list or one page at a time, for a finger or a pointer, and fitted to the visual viewport |
| `src/ui/shell/` | Each layout's frame: beside the list, the list's column, the stage with its island and the status line; on a phone, pages that slide over one another and know when they leave |
| `src/ui/kit/` | What every screen is drawn with: buttons, marks and icons, tags and meta lines, segments, popovers and their menus, sheets, folds, the island and its guard, and what the page says; and their hooks, how often a screen is read again among them, and how what the person opens comes in and leaves |
| `src/ui/{now,session,screen,changes,launch,computers}/` | The screens, each with its styles beside it: the list of what runs and the places agents left; a session's turns, the bar that decides what it asks and its composer; a pane's screen as ink with its keys; what a directory changed; the start sheet with its directories; the computers with their devices and alerts, and pairing |
| `src/ui/` | The page that holds them, how a session is named, the heads-up, the way from a stage to the session in tmux, and the keys a keyboard gives the page |
| `src/**/*.test.ts`, `src/test-setup.ts` | Vitest tests of the modules that need no browser, each beside its module, with a tab's storage of its own |
| `e2e/` | Playwright tests against two computers' tmag and fake agents in a private tmux server |
| `../../.github/workflows/` | `ci.yml`'s client jobs, the checks and end-to-end tests; `client-release.yml`, releases from `client/v*` tags |

## Checks

```sh
pnpm check
pnpm e2e
```

`pnpm e2e` runs every test in WebKit and Chromium at a phone's size, and
in a desktop's window where a test opens one, against tmag built from this
repository. A change to what the page shows comes with a test there; look at
it in a browser too, light and dark. Never point a test at the developer's
tmux server or credentials: `e2e/world.ts` builds its own.

## Conventions

Commits follow Conventional Commits. Code comments and docs are in English.
Biome formats and lints; `pnpm format` applies it. The version lives in
`package.json`, and a `client/vX.Y.Z` tag that matches it releases the built
page, never as the repository's latest release; README.md names that
release. `minimum` in `src/contract.ts` is the tmag release the page needs:
the latest when the page releases, and README.md names it, which a test
keeps so. `client-release.yml` refuses a tag whose tmag code is not that
release's, so tmag releases first. The page keeps no code for a tmag before it.
Keep the MIT license and its copyright.
