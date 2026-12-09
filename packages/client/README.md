# tmag-client

A page for your phone, tablet or computer that shows the coding agents
[tmag](https://github.com/ChrAlpha/tmux-agent-experience) knows on a computer
you left at home, and lets you work with them: read what they were asked and
what they answered, prompt them, stop them, and answer what they ask.

A release is a directory of static files, built from this package, that you
serve next to `tmag serve`. There is no server code. The page speaks only the
[`tmag/http/v2`](https://github.com/ChrAlpha/tmux-agent-experience/blob/main/docs/http-api.md)
contract, on its own origin under `/v2/`, and loads nothing from anywhere else.

## What it shows

On a window 840 pixels wide and 560 tall or more, a laptop's or a tablet's,
the list of sessions stays at the left, what you open shows beside it, and
a status line at the foot, in tmux's register, says which computers answer,
counts what needs you, what failed, what works and what ended unseen, and
names the keys there are. Elsewhere, as on a phone, the page shows one page
at a time, each sliding in over the one you left. Where the pointer is a
finger, or on a phone, every target is 44 pixels and every field 16. It
follows the system's light or dark appearance, reduced motion and forced
colours.

- **Now**: every session tmag knows on each computer the page works with,
  kept current by each computer's `/v2/watch`, each a row: a mark of what it
  does (asks, failed, ended unseen, works, is quiet, starts, rests), its
  name, the agent, its project and branch, what it asks or does, and how
  long ago, then, in a line of its own, whom it is tied to. A session is
  named by its window where you or a start named it, else by what it says
  it works on while it works, as it titles its pane, else by what its last
  turn was asked, else by where it runs, and so wherever another session
  names it. A row decides nothing: it opens the session.
  - First, **Needs you**: what asks you something, then turns that ended
    since you last looked at them, each the longest waiting first, as
    `tmag jump` goes to them. A turn another agent asked for with `tmag
    send --wait` is that agent's to read: it does not wait on you, and its
    session says it answered that agent; one that failed, on a rate limit
    say, waits on you all the same. A turn that sent a `tmag reply` is
    yours to read, as tmag cannot tell whose it was. The title counts what
    needs you, and the page's icon carries a mark while something asks,
    another while turns only ended, as a tab or a window kept open beside
    others shows it. **Review** at the foot of a phone's list, or `n`,
    opens the first of them; deciding what it asks, or Next once you read
    what it answered, goes on to the next, which rises in its place, until
    the review ends where it began.
  - Then the other sessions, as you group them, each right after the one
    that started it where both stand in one section: by **State**, those
    that work (a session tmag has heard nothing from for five minutes while
    no tool runs is quiet, a guess that it may wait on something tmag
    cannot see, a Codex question say, never counted as waiting on you),
    then agents that show no session yet, at a trust dialog say, each
    opening its pane's screen, then those that rest, folded under their
    count; by **Project**, the main worktree of their repository (every
    worktree and directory of a repository is one project), with a way to
    start another agent there; by **Team**, each agent that started others
    with those it started; or by **Computer**, each with how it answers. While a session works, its row
    says the tool it has run for a minute or more, and, in a line of its
    own, what its agent last wrote on its way to its reply.
  - Then **Left behind**: the places agents ran in lately that none runs in
    now, one per worktree, with when one last ran there and how many files
    tracked there it changed and did not commit, as work it left half done.
    A place opens to what it changed, as a session's Changes shows it, with
    Start here and Resume…; its `+` starts an agent there.

  A computer that stops answering keeps its sessions in sight as they were
  last heard, dimmed, with nothing to do on them until it answers again,
  and the page says so once, at its head. While you look at one session,
  the page tells you of another that starts to wait on you.
- **A session**: its head names it and its agent, project and branch, and
  what it does; on a tablet or a computer, it shows the session in tmux,
  switching the terminal you used last at the computer to its pane. Its
  menu says its directory and pane, links to the sessions it is tied to as
  tmag records an agent's asks, starts another agent where it runs, or ends
  this one: its Screen opens with the agent's own `/quit` in the line over
  the keys, which you send with Enter once you see what its prompt holds (a
  line of your own there stays, and End waits for it). Under the head,
  three lenses, which are part of the page's address, so a reload or a
  link keeps them:
  - **Turns**: its last 20 turns as a document, and Earlier turns at its
    top while there are more, which adds the 20 before them where you read
    on, as often as you ask: each the prompts it was given, under who gave
    them (you, a background task, or another agent), and its reply,
    rendered as Markdown, its code lightly coloured, with a way to copy it.
    Turns before the last that ended fold to a line each, with how long
    each took, which opens the turn whole. tmag shows at most 16 KiB of a
    reply: Show all unfolds the rest of one it cut under where you read,
    and Copy takes it whole. A session opens at the start of its last turn
    where that turn is longer than the screen, else at the end, and a
    button goes to the end while you read elsewhere. While a turn runs, a
    line of what the agent says it works on, for how long, and the tool it
    has run for a minute or more, which opens its screen, with Stop; under
    it, what the agent last wrote on its way to its reply, over how long
    ago and how many updates it wrote, which open all of them as written,
    each at its time. A turn that ended says after its reply how long it
    took and how many updates its agent wrote, which open the same way. A
    turn that ended while the page showed it to you is seen.
  - **Screen**: what the pane that shows the session shows, in its
    terminal's colours, with keys to answer what it asks there (a trust
    dialog, a login, a menu) and a line over them for what to type: tmag
    types them only while the pane still shows the screen you read. Beside
    the list, the screen keeps the pane's columns and rows, in type between
    10 and 13 pixels, and `i` or a click gives it the keyboard; on a phone
    it fits the width where its type stays 9 pixels or more, else it shows
    at 11 pixels from its foot and pans, and a double tap shows it whole.
  - **Changes**: what its branch changed since it left `main` (else
    `master`, or a branch, tag or commit you name), committed or not, with
    the commits it made, or only what it has not committed. Beside the
    list, a table of the files over all their patches, each read as it
    comes near, its lines numbered, its code lightly coloured, scrolling
    sideways; on a phone, the files, and each file's patch on a page of its
    own, its lines wrapped. A comment on a line stays with that line as the
    agent changes the file, and goes into your review as `path:LINE:
    comment` with the line quoted.

  What it asks shows in its turns, each request whole: a permission (its
  command, edit or fields), a question (its options, and Other… for your
  own answer), a plan (as Markdown). A bar at the foot decides one at a
  time, the others a step away: Allow or Deny… (with a reason), Submit or
  Decline…, Approve or Keep planning…. The bar takes no tap for a moment
  each time it comes to another request, so a tap meant for what was there
  decides nothing. One the page can no longer answer says so, and opens
  the screen where the agent still asks. Otherwise the foot is the box to
  prompt it, which sends your review of its changes with what you type.
- **Keys**: with a keyboard, `n` goes on to the next session that needs
  you; `j` and `k` go down and up the list, opening each session beside it,
  or on a phone to each row, which Enter opens; `c` starts an agent, `[`
  shows or hides the list, and `?` on the status line lists them all. On a
  session, `1`, `2` and `3` show its Turns, Screen and Changes, `g` shows it
  in tmux, and `/` goes to the box to prompt it, which Escape leaves; ⌘ or
  Ctrl with Enter allows, submits or approves what it asks, with Backspace
  denies it, and with Shift and Backspace denies it with a reason. On a
  Screen, `/` goes to the line over its keys, and `i` or a click gives the
  screen itself the keyboard, as its outline lights: what you press goes to
  the agent as tmag types it, Escape and Ctrl+C, D, A, E and U too (Ctrl+C
  copies what you selected instead), while a character tmag does not type,
  and what you paste, goes into the line for you to send; Ctrl+] gives the
  keyboard back. None of them while you type in a field or on a screen,
  while a menu or a dialog is open, or with Alt or a modifier they do not
  name; a key you hold acts once, but `j` and `k`, which step on.
- **New agent**: a sentence whose words you change, Start [an agent] in [a
  directory] on [a computer]: one of the agents the computer has (Claude
  Code, Codex, Pi or oh-my-pi, those on the `PATH` tmag runs with), or a
  template you set as `@tmag-start-NAME` in tmux, in a directory you choose
  from where agents ran lately, or type with the directories it completes
  in, with a first prompt. Where an agent already runs in that work tree,
  it starts in a worktree of its own, on a branch you name, unless you run
  it beside the other. Resume, in place of Start, opens the agent's own
  list of its conversations, on its screen, for you to pick one. It opens
  in a window beside `tmag serve`'s. One that shows no session within 20
  seconds, at a trust dialog say, opens on its pane's screen, with its
  keys; a tmag of 0.8.0 waits two minutes for it first.
- **Computers**: those the page works with, how each answers, and the
  devices each admits: pair another device there with a code the page
  shows, or revoke one you lost, with the devices it paired. Forgetting a
  computer revokes this device there. Each says whether it sends alerts,
  and, where it does not, gives the lines that send them through ntfy. And
  the way to add one.

Start, keys, changes, and an agent's asks need a tmag newer than 0.7.0; the
directories, repositories and templates the page offers, changes since a
branch, the devices, the agents a computer has, resuming a conversation, a
running agent's title and whether a computer sends alerts, which turn
answered an agent, who started a session, windows' names, the tool a session
runs, what a place left was not committed, showing a session in tmux and
reading a turn whole, one newer than 0.8.0; the keys past the bar's and
reading the screen keys made with them, one newer than 0.10.2; earlier
turns, what an agent wrote on its way to a reply and how long a turn took,
one newer than 0.11.0. On an older one the page leaves them out, counts
every turn you have not seen as waiting on you, compares with HEAD, takes a
directory as a path, among those its sessions run in, offers every agent,
leaves devices to `tmag auth` on the computer, and shows all of a reply it
cut, or copies it whole, only while its turn is the latest the session
finished; else Copy copies what shows, and says it is cut.

## Set up with Tailscale

You need tmag 0.7.0 or later on the computer, and [Tailscale](https://tailscale.com)
with [HTTPS certificates](https://tailscale.com/kb/1153/enabling-https) on the
computer and the phone. In the commands below, replace `box.tail1234.ts.net`
with the computer's name in your tailnet: `Self.DNSName` in
`tailscale status --json`, without its final dot.

1. Get the latest release, which this README names, check it, and unpack it
   in a directory of its own, here `~/tmag-client/web`:

   ```sh
   mkdir -p ~/tmag-client && cd ~/tmag-client
   release=https://github.com/ChrAlpha/tmux-agent-experience/releases/download/client/v0.4.0
   curl -fsSLO "$release/tmag-client.tar.gz"
   curl -fsSLO "$release/checksums.txt"
   sha256sum -c checksums.txt
   rm -rf web && mkdir web && tar -xzf tmag-client.tar.gz -C web
   ```

   On macOS, check it with `shasum -a 256 -c checksums.txt`. Each archive is
   also attested to the workflow that built it: `gh attestation verify
   tmag-client.tar.gz --repo ChrAlpha/tmux-agent-experience` shows that.

2. Let `tmag serve` accept the page's address and serve the page, in
   `~/.tmux.conf`:

   ```tmux
   set -g @tmag-serve "--host box.tail1234.ts.net --origin https://box.tail1234.ts.net --page $HOME/tmag-client/web"
   ```

   Reload the configuration and press `prefix + M-r`: tmag serve runs in a
   window of its own, on `127.0.0.1:7777`, until you close that window, and
   gives the page beside its API. On the computer itself the page is then at
   `http://127.0.0.1:7777/`, paired as step 4 pairs the phone. `--page` needs
   a tmag newer than 0.8.0: with an older one, leave it out.

3. Serve them on the tailnet:

   ```sh
   sudo tailscale serve --bg http://127.0.0.1:7777
   ```

   Tailscale keeps this configuration across restarts; `tailscale serve status`
   shows it. Without `sudo` it needs `sudo tailscale set --operator=$USER` once.
   A tmag of 0.8.0 or older serves no page: serve the page's directory and the
   API apart instead,

   ```sh
   sudo tailscale serve --bg --set-path / "$HOME/tmag-client/web"
   sudo tailscale serve --bg --set-path /v2 http://127.0.0.1:7777/v2
   ```

   where Tailscale's macOS app, which cannot serve a directory, takes the
   page from a server on loopback, for instance `python3 -m http.server --bind 127.0.0.1 --directory ~/tmag-client/web 7778`
   in a tmux window, with `tailscale serve --bg --set-path / http://127.0.0.1:7778`.

4. Pair the phone. On the computer run

   ```sh
   tmag auth pair phone
   ```

   then open `https://box.tail1234.ts.net` on the phone and enter the code it
   printed. A code works once, for ten minutes, and gives the phone a credential
   of its own. The page lists it under Computers, where it pairs other devices
   with codes of their own and revokes any of them; `tmag auth revoke ID` on the
   computer revokes one too.

   The page keeps the credential in the browser's storage. On iOS, Safari and a
   Home Screen web app each have their own, and links from notifications open in
   Safari: pair in Safari. Safari may clear the storage of a site you have not
   opened for a week; pair again then.

## Several computers

The page works with the computer that serves it and with others, each paired on
its own. The computer that serves the page reaches another's `tmag serve`
through an SSH tunnel and serves it at `/NAME/v2/`; the page stays on one
origin. For a computer `mini` that `box` reaches over SSH:

1. On `mini`, let `tmag serve` accept the page's address, as in step 2 above
   but with `box`'s name and no page, and start it with `prefix + M-r`:

   ```tmux
   set -g @tmag-serve '--host box.tail1234.ts.net --origin https://box.tail1234.ts.net'
   ```

2. On `box`, keep a tunnel to it in a tmux window, and serve it at `/mini/v2`:

   ```sh
   tmux new-window -d -n mini-tunnel 'ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:7779:127.0.0.1:7777 mini'
   sudo tailscale serve --bg --set-path /mini/v2 http://127.0.0.1:7779/v2
   ```

   Each other computer takes a port of its own on `box`: 7780 for the next.

3. On the page, open **Computers**, choose **Add a computer**, name it
   `mini`, and enter the code `tmag auth pair phone` prints on `mini`.

A name is lowercase letters, digits and `-`. The page will not add a computer
it already works with at another name: it revokes the credential just made
there, or, where it cannot, tells you which one to revoke.

## Notifications with ntfy

tmag runs `@tmag-notify` when an agent waits for you or finishes and you are not
at the terminal. To get those alerts from [ntfy](https://ntfy.sh), with a tap
that opens the session on the page, add to `~/.tmux.conf`:

```tmux
set -g @tmag-notify 'curl -fsS -m 10 -H "Title: $TMAG_TITLE" -H "Click: https://box.tail1234.ts.net/#/s/$TMAG_SESSION" -d "$TMAG_MESSAGE" https://ntfy.sh/your-topic'
```

and subscribe to the topic in the ntfy app. On another computer, put its name
in the link: `https://box.tail1234.ts.net/#/mini/s/$TMAG_SESSION`. Under
Computers, the page gives this line for a computer that sends no alerts, with
`set -g @tmag-alert blocked,finished` before it, its name in the link and a
long random topic in it, to copy. A link
that ends in `${TMAG_REQUEST:+/r/$TMAG_REQUEST}` opens the request the agent
waits on, when it waits on one. Anyone who knows a topic's name on
ntfy.sh can read it, so choose a long random one, or run your own ntfy server. An
alert holds only what tmag knows of the session: the agent, the session's id in
the link, the tool it asks for, the directory's name, the pane and the
computer's name. `tmag notify` sends a test alert.

## Updating

Run step 1 again with the release this README names, then reload the page.
`tmag serve`, or `tailscale serve`, keeps serving the same directory.

## Developing

In `packages/client` of tmux-agent-experience, with Node.js 22 or later and
pnpm:

```sh
pnpm install
pnpm check    # Biome, TypeScript and the unit tests
pnpm dev      # the page on http://localhost:5173, /v2/ proxied to tmag serve
```

`pnpm dev` and `pnpm preview` proxy `/v2/` to `TMAG_SERVE`
(default `http://127.0.0.1:7777`) as `tailscale serve` does, and `/NAME/v2/`
to each `NAME=URL` in `TMAG_COMPUTERS`, separated by commas; a tmag serve they
reach needs `--host localhost:5173 --origin http://localhost:5173` (4173 for
`preview`).

`pnpm e2e` builds the page and runs the end-to-end tests in WebKit and
Chromium, at a phone's size and in a desktop's window, against tmag and the
fake agents built from this repository, or from the checkout `TMAG_SRC` names,
in private tmux servers, one for each of two computers: nothing touches your
own sessions. They need Go, tmux and
`pnpm exec playwright install chromium webkit`.

## History

The client started on 2026-11-07 as a Go gateway extracted from tmag's
`feat/remote` branch, with its own browser admission, tunnel adapters and
multi-machine inventory, in a repository of its own, ChrAlpha/tmag-client.
Once tmag's HTTP API carried owner credentials, pairing and every control gate
itself, the page replaced the gateway. It came to tmag's repository with its
history on 2026-11-27. `docs/research/herdr.md` is the research that started
the exploration.
