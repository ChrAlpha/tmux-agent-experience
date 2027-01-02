// Command fakeagent impersonates an interactive coding agent in end-to-end
// tests. Install it as "claude", "claude.exe", "codex", "pi", "omp" or "agy";
// the name selects the agent, and with it the names its hooks give events (for
// Pi and oh-my-pi, those tmag's extensions report) and its transcript's
// format. Installed
// under any other name a declared agent could have, it is an agent tmag does
// not know: its hooks run `tmag hook NAME` with Codex's event names, its
// inbox speaks the extension framing and answers a turns request from the
// turns it holds, and it writes no transcript; without FAKE_HOOKS it is an
// agent that adapted nothing at all.
//
// Environment:
//
//	FAKE_SESSION  session id reported to hooks
//	FAKE_OUT      file that receives every submitted line
//	FAKE_TITLE    terminal title to set on start (OSC 0)
//	FAKE_HOOKS    "1" to run `tmag hook` itself, as in-process agents do
//	FAKE_TURN_MS  how long a turn lasts (default 200)
//	FAKE_FIRST_MS how long after its session starts it takes a first prompt
//	              given with its command, as an agent that loads a while
//	FAKE_MODE     the mode its hooks report, as Pi's and oh-my-pi's do
//	FAKE_KEYS     "1" to read keys as a TUI does: Escape interrupts a turn
//	FAKE_INBOX    "1" to serve the session's inbox: Claude Code's envelope,
//	              or Pi's and oh-my-pi's extension framing
//	FAKE_INBOX_DROP "1" to take a send and drop the extension's answer
//	FAKE_STATUS   "1" to write Claude Code's session status file, under
//	              CLAUDE_CONFIG_DIR or $HOME/.claude, naming its own start as
//	              Claude Code does (/proc's start time on Linux, elsewhere
//	              ps's lstart in the C locale and UTC): idle, busy while a turn
//	              runs, and waiting while any dialog is up. Dialogs then go as
//	              in Claude Code 2.1.332: each answer hook runs in a session of
//	              its own, which outlives the agent, and an answer in the
//	              terminal tells no hook: "yes" runs the call for the rest of
//	              the turn while its hook waits on, and anything else ends the
//	              hooks and the turn
//	FAKE_PERMISSION_MODE the permission_mode its hooks report
//	FAKE_ANSWER   "1" to open dialogs as Claude Code does, an answer hook
//	              waiting beside each: "block" asks about a Bash call,
//	              "block2" about two Read calls at once, as parallel calls
//	              ask, "ask" asks a question, and "plan" asks to approve the
//	              plan it wrote beside its transcript, as plan mode does; the
//	              next line ("yes" or anything else) answers the first dialog
//	              in the terminal
//	FAKE_TASK_TITLE "1" for claude to title its pane as Claude Code does in
//	              tmux: "✳ Claude Code", then, half a second after the
//	              session's first prompt, "✳" and that prompt's first words,
//	              which stand for the summary Claude Code has a model write
//	TMAG_BIN      tmag binary
//
// It turns on bracketed paste as the agents' TUIs do, so that a pasted
// prompt of several lines is one prompt; as claude it writes a prompt
// pasted whole in its transcript as Claude Code does (claudePaste).
// Prompts starting with "/" behave
// like slash commands: no turn, no hooks; "/notify" alone runs the idle
// notification hook Claude Code sends after a while idle. The prompt "block" raises a
// permission prompt; in Pi (an extension's dialog) and oh-my-pi (a tool
// approval) it starts a turn the next line ends, answering it in the
// terminal ("yes" or anything else). The prompt "sleep", alone or followed by
// words, or one whose last line is, starts a turn that lasts a minute unless
// "/end" or an interrupt ends it first; the words, if any, are a message the
// agent writes on its way as the turn starts, its first update.
// A line "/end" typed while a turn runs ends it at once, as its time running
// out would, and a line "/say WORDS" writes another update; outside a turn
// each is a slash command like the others. As claude, the prompt
// "background", alone or followed by words, or one whose last line is,
// starts a turn that writes the words as its first update, starts a
// subagent and ends at once with its reply, its Stop listing the subagent
// among its background tasks, as do the Stops after it until a line "/done"
// typed while no turn runs ends the subagent; otherwise "/done" is a slash
// command like the others, and to the other agents "background" is a prompt
// like any. A line
// "/quit" typed while no turn runs ends the agent and its session, as the
// agents' own /quit does. A prompt
// "tmag ARGS", or one whose last line is, as a peer's prompt under tmag's
// first line may be, is a turn whose Bash tool runs tmag ARGS, with the
// variable the agent sets for its tools naming the session, whether the
// prompt was typed or came through the inbox; FAKE_OUT gets "tool CODE
// OUTPUT".
// A last argument that is no option is its first prompt, as `codex TASK`
// takes one, except as Claude Code's background worker (`daemon run`); the
// other arguments are ignored, but for "--resume" ("resume" as Codex): then
// it is first the agent's picker of the sessions to resume, which lists its
// session and waits for a line, Enter alone too, before it reports that
// session, resumed, and it takes no first prompt.
// Every prompt, and how each dialog was answered, goes to FAKE_OUT: in the
// terminal "terminal:LINE", through its answer hook "hook:BEHAVIOR[:MESSAGE]",
// followed by " QUESTION=LABEL" for each answer to a question and by
// " plan=LINE" for the first line of the plan an approval hands back.
//
// Each turn ends with the reply "answered: LINE", LINE being the prompt's
// last line, which goes to the transcript the hooks name, in the agent's
// format, before the Stop hook runs. An update goes there as the agent's
// message that calls a tool: Claude Code's text and tool_use blocks, Codex's
// AgentMessage of the commentary phase, Pi's and oh-my-pi's text and
// toolCall. Every line written there carries its time, as the agents'; a
// declared agent holds its updates with its turns.
//
// As agy it is Antigravity CLI 1.5: its hooks send their own camelCase
// payloads, the conversation for a session, and report its start only at
// its first prompt, none when its command resumes one (--conversation ID,
// -c); an execution is PreInvocation (invocationNum 0, initialNumSteps the
// steps written so far, which names the turn), a model call that calls a
// tool, PreToolUse and PostToolUse about its toolCall and PreInvocation
// again, and Stop (terminationReason NO_TOOL_CALL) once the model answers;
// nothing is reported of /quit or an end of input. Its transcript is
// transcript_full.jsonl, one step a line, under
// .gemini/antigravity-cli/brain/SESSION/.system_generated/logs in its
// working directory. A line typed while a turn runs waits for the turn to
// end, and Escape interrupts the turn with no hook at all, writing the
// step it cancelled and leaving such lines unsent, "draft LINE" each in
// FAKE_OUT. -i TEXT gives it its first prompt, and -p TEXT runs TEXT for a
// program: a session whose turn's reply it prints, exiting as the turn
// ends. The prompt "subagent" calls invoke_subagent, which starts a
// subagent, SESSION-sub, that reports under its own conversation and
// transcript and runs on after the turn until "/end" ends it; its message
// then starts a turn of the session's, a SYSTEM_MESSAGE step.
//
// Run as "codex app-server ..." it imitates Codex's shared daemon instead: it
// runs `tmag hook codex` for every JSON payload line on stdin, as its own
// child, outside any pane's agent, and serves the control socket under
// $CODEX_HOME (thread/read, turn/start, turn/steer, turn/interrupt, and approvals: a
// PermissionRequest it runs becomes an approval request that thread/resume
// replays and a client answers, about the call the thread's last PreToolUse
// of that tool started, as Codex names it). A line {"tool":[ARGS],
// "session_id":THREAD} runs tmag ARGS as a tool of that thread, and its
// answer line is {"code":CODE,"out":OUTPUT} instead. With FAKE_HOOKS=1 and
// FAKE_SESSION set it first reports that session's start. A turn started
// through the socket lasts FAKE_TURN_MS, default 0, and its prompt goes to
// FAKE_OUT as "THREAD PROMPT"; the daemon keeps each thread's rollout in
// its directory.
//
// As a host CLI it answers --version, prints FAKE_PLUGIN_LIST (default "[]";
// as omp FAKE_OMP_PLUGIN_LIST, default `{"npm":[]}`) for "plugin list
// --json", and appends any other plugin command, or as pi any package
// command (install, remove), to FAKE_PLUGIN_LOG.
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math/rand/v2"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/ChrAlpha/tmux-agent-experience/internal/codexsvc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/codexsvc/svctest"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
)

// message is one inbox delivery: name, mode and session are Claude Code's
// envelope, empty for Pi's and oh-my-pi's extension framing. An interrupt asks
// the loop to stop its running turn; done reports what the loop did.
type message struct {
	name, mode, session, text string
	interrupt                 bool
	answer                    bool
	allow                     bool
	done                      chan error
}

const piDialogID = "abcde1234567"

var (
	errInboxChanged = errors.New("this agent now serves another session")
	errInboxIdle    = errors.New("this agent runs no turn to interrupt")
)

// pasteID is the id Claude Code names a session's pastes with.
var pasteID = fmt.Sprintf("%04x", rand.IntN(1<<16))

// names are the names an agent's hooks give the events the fake reports:
// a session's start and end, a prompt, a tool call's start and end, a turn's
// end, a permission prompt and its answer in the terminal.
type names struct {
	start, end, prompt, toolStart, toolEnd, stop, ask, answered string
}

var eventNames = map[string]names{
	"claude": {"SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "PermissionRequest", ""},
	"codex":  {"SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "PermissionRequest", ""},
	"pi":     {"session_start", "session_shutdown", "message_end", "tool_execution_start", "tool_execution_end", "agent_settled", "ui_prompt_start", "ui_prompt_end"},
	"omp":    {"session_start", "session_shutdown", "message_end", "tool_execution_start", "tool_execution_end", "agent_end", "tool_approval_requested", "tool_approval_resolved"},
	// Antigravity CLI reports no session's end, prompt or dialog.
	"agy": {"SessionStart", "", "PreInvocation", "PreToolUse", "PostToolUse", "Stop", "", ""},
}

// piLike reports whether agent writes Pi's session format, and reports to
// tmag through tmag's extensions.
func piLike(agent string) bool { return agent == "pi" || agent == "omp" }

// note records why an optional fake facility is absent. FAKE_OUT is what the
// tests read; stderr reaches the pane when no out file is set.
func note(format string, args ...any) {
	msg := fmt.Sprintf(format, args...)
	if out := os.Getenv("FAKE_OUT"); out != "" {
		if f, err := os.OpenFile(out, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600); err == nil {
			fmt.Fprintln(f, msg)
			f.Close()
			return
		}
	}
	fmt.Fprintln(os.Stderr, msg)
}

func main() {
	// Claude Code's npm package runs its native executable as claude.exe.
	agent := strings.TrimSuffix(filepath.Base(os.Args[0]), ".exe")
	if len(os.Args) > 1 && (os.Args[1] == "--version" || os.Args[1] == "plugin" || agent == "pi" && (os.Args[1] == "install" || os.Args[1] == "remove")) {
		hostCLI(os.Args[1:])
		return
	}
	ev := eventNames[agent]
	declared := proc.Declarable(agent)
	if declared {
		ev = eventNames["codex"]
	}
	if agent == "codex" && len(os.Args) > 1 && os.Args[1] == "app-server" {
		daemon()
		return
	}
	session := os.Getenv("FAKE_SESSION")
	cwd, _ := os.Getwd()
	// writeStatus writes Claude Code's status file, whole, with what waits on
	// the person while a dialog is up; native says the fake writes one.
	writeStatus := func(status, waitingFor string) {}
	native := false
	if agent == "claude" && os.Getenv("FAKE_STATUS") == "1" {
		if path, start, ok := claudeStatus(); ok {
			native = true
			writeStatus = func(status, waitingFor string) {
				if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
					return
				}
				now := time.Now().UnixMilli()
				doc := map[string]any{
					"sessionId": session, "kind": "interactive", "status": status, "waitingFor": nil,
					"statusUpdatedAt": now, "updatedAt": now, "procStart": start,
				}
				if waitingFor != "" {
					doc["waitingFor"] = waitingFor
				}
				b, _ := json.Marshal(doc)
				if os.WriteFile(path+".tmp", b, 0o600) == nil {
					_ = os.Rename(path+".tmp", path)
				}
			}
			writeStatus("idle", "")
		}
	}
	turnMS, err := strconv.Atoi(os.Getenv("FAKE_TURN_MS"))
	if err != nil {
		turnMS = 200
	}
	// Claude Code titles its pane with a glyph and the session's task, which
	// it has none of until a first prompt.
	taskTitle := agent == "claude" && os.Getenv("FAKE_TASK_TITLE") == "1"
	title := os.Getenv("FAKE_TITLE")
	if taskTitle {
		title = "✳ Claude Code"
	}
	if title != "" {
		setTitle(title)
	}
	// The inbox is served for the session's whole life, before its first hook
	// can name it, and receives one line per send. Like Codex, listen on a
	// short path: the harness keeps $TMUX_TMPDIR short, and a test's temporary
	// directory can exceed the platform's Unix socket limit.
	var inbox string
	// A declared agent holds its turns itself, which its inbox gives.
	var held history
	// The agent takes messages into a queue of its own while its loop is busy,
	// as Claude Code's holds up to 50 accepted messages, so a delivery ends
	// once the message is queued, not once the agent's loop reads it.
	messages := make(chan message, 50)
	if os.Getenv("FAKE_INBOX") == "1" {
		dir, err := os.MkdirTemp(os.Getenv("TMUX_TMPDIR"), "fake-inbox")
		if err != nil {
			note("inbox: %v", err)
		} else {
			path := filepath.Join(dir, agent+".sock")
			if ln, err := net.Listen("unix", path); err != nil {
				note("inbox %s: %v", path, err)
				os.RemoveAll(dir)
			} else {
				inbox = path
				defer func() {
					ln.Close()
					os.RemoveAll(dir)
				}()
				go serveInbox(ln, agent, messages, &held)
			}
		}
	}
	if agent == "claude" {
		fakeInbox = inbox
	}
	transcript := filepath.Join(cwd, session+".jsonl")
	if agent == "agy" {
		transcript = agyTranscript(cwd, session)
	}
	payloadOf := func(event string, extra map[string]any) []byte {
		payload := map[string]any{"hook_event_name": event, "session_id": session, "cwd": cwd, "transcript_path": transcript}
		if agent == "agy" {
			// A subagent's events give its own conversation and transcript.
			payload = map[string]any{"hookEventName": event, "conversationId": session, "rootConversationId": session, "cwd": cwd,
				"workspacePaths": []string{cwd}, "transcriptPath": transcript, "artifactDirectoryPath": agyBrain(cwd, session), "modelName": "fake"}
		}
		if mode := os.Getenv("FAKE_MODE"); mode != "" {
			payload["mode"] = mode
		}
		if mode := os.Getenv("FAKE_PERMISSION_MODE"); mode != "" {
			payload["permission_mode"] = mode
		}
		if inbox != "" && (piLike(agent) || declared) {
			payload["inbox"] = inbox
		}
		for k, v := range extra {
			payload[k] = v
		}
		b, _ := json.Marshal(payload)
		return b
	}
	hook := func(event string, extra map[string]any) {
		if os.Getenv("FAKE_HOOKS") != "1" {
			return
		}
		cmd := exec.Command(os.Getenv("TMAG_BIN"), "hook", agent)
		cmd.Stdin = strings.NewReader(string(payloadOf(event, extra)))
		switch {
		case agent == "claude" && inbox != "":
			cmd.Env = setEnv(os.Environ(), "CLAUDE_CODE_MESSAGING_SOCKET", inbox)
		case agent == "agy":
			// Antigravity CLI gives its hooks the conversation they are about.
			conversation, ok := extra["conversationId"].(string)
			if !ok {
				conversation = session
			}
			cmd.Env = setEnv(os.Environ(), toolVars[agent], conversation)
		}
		_ = cmd.Run()
	}
	// agy is Antigravity CLI's conversation, as its hooks and transcript
	// tell of it.
	agy := &agyConversation{session: session, cwd: cwd, log: agyLog{path: transcript}, hook: hook}
	if agent == "agy" {
		// A conversation it resumes numbers on from the steps it holds.
		agy.log.steps = agy.log.count()
	}
	turnKey := "turn_id"
	if agent == "claude" {
		turnKey = "prompt_id"
	}
	// background is the subagent a turn left running as it ended, until
	// "/done" ends it: Claude Code's Stop lists it meanwhile.
	background := ""
	// stopped reports the end of a turn, how it ended when the agent says.
	stopped := func(turn, how string) {
		extra := map[string]any{turnKey: turn}
		switch agent {
		case "claude":
			extra["last_assistant_message"] = "done"
			if background != "" {
				extra["background_tasks"] = []map[string]string{{"id": background, "type": "subagent"}}
			}
		case "pi":
			extra["stop_reason"] = how
		case "omp":
			extra["stop_reason"] = how
		}
		hook(ev.stop, extra)
	}

	input := readInput(os.Getenv("FAKE_KEYS") == "1")
	source, resume := "startup", "--resume"
	if agent == "codex" {
		resume = "resume"
	}
	// Antigravity CLI opens no picker: it resumes the conversation its
	// command names.
	picking := agent != "agy" && slices.Contains(os.Args[1:], resume)
	first, printing := argvPrompt(os.Args[1:]), false
	if agent == "agy" {
		first, printing, agy.resumed = agyArgs(os.Args[1:])
	}
	if picking {
		fmt.Printf("Resume a session\n> %s  answered earlier\nEnter resumes it\n", session)
		if _, ok := <-input; !ok {
			return
		}
		source = "resume"
	}
	// An agent takes a moment to start before its first hook.
	if ms, err := strconv.Atoi(os.Getenv("FAKE_START_MS")); err == nil {
		time.Sleep(time.Duration(ms) * time.Millisecond)
	}
	if agent != "agy" {
		// Antigravity CLI reports its conversation's start at its first prompt.
		hook(ev.start, map[string]any{"source": source})
	}
	if !printing {
		fmt.Print("\033[?2004h")
		fmt.Println("ready")
	}

	record := func(line string) {
		if out := os.Getenv("FAKE_OUT"); out != "" {
			f, err := os.OpenFile(out, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
			if err == nil {
				fmt.Fprintln(f, line)
				f.Close()
			}
		}
	}
	// A turn runs while further input arrives: Escape interrupts it, lines
	// wait for it to end.
	var (
		n       int
		turn    string
		asked   string // the turn's prompt
		titled  bool   // the pane has the session's task for its title
		ends    <-chan time.Time
		waiting []keyInput
		// dialogs are the permission dialogs open, which Claude Code shows on
		// screen one after another while their PermissionRequest hooks run;
		// allowed are the calls a Yes in the terminal, told to no hook, let run
		// until the turn ends.
		dialogs []*prompt
		allowed []*prompt
		decided = make(chan decision)
	)
	// A session started again numbers on from the turns its transcript
	// holds, so its turns and messages keep ids of their own, as an agent's
	// do.
	n = lastTurn(transcript, "t")
	// begin starts a turn of the prompt; end ends the calls allowed to run
	// until then, and their batch, and finishes the turn with its reply.
	begin := func(in keyInput) {
		line := in.line
		turn, asked = fmt.Sprintf("t%d", n), line
		switch {
		case agent == "agy":
			turn = agy.prompt(line)
			return
		case declared:
			held.begin(turn, line)
		case agent == "claude" && in.pasted:
			writeTurn(agent, session, transcript, turn, claudePaste(line), "")
		default:
			writeTurn(agent, session, transcript, turn, line, "")
		}
		hook(ev.prompt, map[string]any{turnKey: turn, "prompt": line})
		writeStatus("busy", "")
		if taskTitle && !titled {
			// Claude Code titles the session half a second or so after its
			// prompt, once a model has written the title, and no hook
			// follows.
			titled = true
			time.AfterFunc(500*time.Millisecond, func() { setTitle("✳ " + task(line)) })
		}
	}
	end := func() {
		if len(allowed) > 0 {
			for _, p := range allowed {
				hook("PostToolUse", map[string]any{turnKey: turn, "tool_name": p.tool, "tool_use_id": p.call})
			}
			hook("PostToolBatch", map[string]any{turnKey: turn})
			allowed = nil
		}
		switch {
		case agent == "agy":
			agy.answer(reply(asked))
			if printing {
				fmt.Println(reply(asked))
			}
			return
		case declared:
			held.end(reply(asked))
		default:
			writeTurn(agent, session, transcript, turn, "", reply(asked))
		}
		stopped(turn, "stop")
		writeStatus("idle", "")
	}
	// update writes a message the agent writes on its way in the running
	// turn, which calls a tool.
	updates := 0
	update := func(text string) {
		if text == "" {
			return
		}
		updates++
		switch {
		case declared:
			held.update(text)
		case agent == "agy":
			// The call it makes runs until the agent writes again.
			agy.done()
			agy.call(text, "run_command")
		default:
			writeUpdate(agent, transcript, turn, fmt.Sprintf("%s-u%d", turn, updates), text)
		}
	}
	// ask opens a dialog like Claude Code's for each input, about calls of
	// tool that start at once, as parallel calls do: the calls start, the
	// agent waits on the person, an answer hook waits beside each dialog, and
	// whichever answers a dialog first decides it.
	ask := func(tool string, inputs ...map[string]any) {
		opened := make([]*prompt, len(inputs))
		for i := range inputs {
			if i > 0 {
				n++ // a call id of its own
			}
			opened[i] = &prompt{tool: tool, call: fmt.Sprintf("u%d", n)}
			hook("PreToolUse", map[string]any{turnKey: turn, "tool_name": tool, "tool_use_id": opened[i].call})
		}
		dialogs = append(dialogs, opened...)
		waitingFor := "permission prompt"
		if tool == "AskUserQuestion" {
			waitingFor = "input needed"
		}
		writeStatus("waiting", waitingFor)
		for i, p := range opened {
			payload := payloadOf("PermissionRequest", map[string]any{turnKey: turn, "tool_name": tool, "tool_input": inputs[i]})
			cmd := exec.Command(os.Getenv("TMAG_BIN"), "answer-hook", agent)
			cmd.Stdin = strings.NewReader(string(payload))
			var out bytes.Buffer
			cmd.Stdout = &out
			// Claude Code runs a hook in a session of its own, with no
			// terminal: the hook outlives an agent killed with SIGKILL.
			cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: native}
			if err := cmd.Start(); err != nil {
				note("answer hook: %v", err)
				continue
			}
			p.hook = cmd.Process
			go func() {
				_ = cmd.Wait()
				decided <- decision{p, out.Bytes()}
			}()
		}
	}
	// settle closes dialog p, its call run if allowed and refused otherwise, as
	// its answer hook decided, or the terminal of an agent that writes no
	// status. The last dialog lets the agent go on, and the turn ends once the
	// calls' batch resolved, at once or as the calls a Yes in the terminal let
	// run end: Claude Code reports a refused call only there.
	settle := func(p *prompt, allow bool) {
		dialogs = slices.DeleteFunc(dialogs, func(o *prompt) bool { return o == p })
		if len(dialogs) == 0 {
			writeStatus("busy", "")
		}
		call := map[string]any{turnKey: turn, "tool_name": p.tool, "tool_use_id": p.call}
		switch {
		case piLike(agent):
			hook(ev.answered, call)
			hook(ev.toolEnd, call)
		case allow:
			hook("PostToolUse", call)
		}
		if len(dialogs) > 0 {
			return
		}
		if len(allowed) > 0 {
			ends = time.After(time.Duration(turnMS) * time.Millisecond)
			return
		}
		if !piLike(agent) {
			hook("PostToolBatch", map[string]any{turnKey: turn})
		}
		end()
	}
	// answered answers the dialog on screen in the terminal as Claude Code
	// 2.1.332 does, telling no hook: Yes lets its call run until the turn
	// ends, its answer hook left waiting, and shows the next dialog, or lets
	// the agent go on once none is left; anything else interrupts the turn and
	// ends every hook its dialogs left waiting.
	answered := func(yes bool) {
		if !yes {
			for _, p := range slices.Concat(dialogs, allowed) {
				if p.hook != nil {
					_ = p.hook.Signal(syscall.SIGTERM)
				}
			}
			dialogs, allowed = nil, nil
			writeStatus("idle", "")
			return
		}
		allowed, dialogs = append(allowed, dialogs[0]), dialogs[1:]
		if len(dialogs) == 0 {
			writeStatus("busy", "")
			ends = time.After(time.Duration(turnMS) * time.Millisecond)
		}
	}
	// toolTurn is a turn on prompt whose Bash tool runs command.
	toolTurn := func(prompt keyInput, command string) {
		begin(prompt)
		call := map[string]any{turnKey: turn, "tool_name": "Bash", "tool_use_id": fmt.Sprintf("u%d", n)}
		if agent == "agy" {
			agy.call("", "run_command")
		} else {
			hook(ev.toolStart, call)
		}
		code, out := tool(agent, session, strings.Fields(command)[1:])
		record(fmt.Sprintf("tool %d %s", code, strings.Join(strings.Fields(out), " ")))
		if agent == "agy" {
			agy.done()
		} else {
			hook(ev.toolEnd, call)
		}
		ends = time.After(time.Duration(turnMS) * time.Millisecond)
	}
	// backgroundTurn is a turn on prompt that starts a subagent and ends at
	// once with its reply, the subagent running on in the background.
	backgroundTurn := func(prompt keyInput) {
		begin(prompt)
		update(wordsAfter(prompt.line, "background"))
		background = turn + "-agent"
		hook("SubagentStart", map[string]any{turnKey: turn, "agent_id": background, "agent_type": "general-purpose"})
		end()
	}
	handle := func(in keyInput) {
		line := in.line
		n++
		record(line)
		answering := os.Getenv("FAKE_ANSWER") == "1"
		switch {
		case len(dialogs) > 0 && native:
			// The person answers the dialog on screen in the terminal, which
			// the agent tells its hooks nothing of.
			record("terminal:" + line)
			answered(line == "yes")
		case len(dialogs) > 0:
			// The person answers the dialog on screen in the terminal.
			record("terminal:" + line)
			settle(dialogs[0], line == "yes")
		case line == "/notify":
			// The notification Claude Code sends once it has been idle a
			// while: a hook that changes nothing.
			hook("Notification", map[string]any{turnKey: turn, "notification_type": "idle_prompt"})
		case line == "/pretool":
			// A tool call outside a turn, for tests that need one hook alone.
			n++
			hook(ev.toolStart, map[string]any{turnKey: turn, "tool_name": "Bash", "tool_use_id": fmt.Sprintf("u%d", n)})
		case line == "/done" && background != "":
			// The subagent a turn left running ends.
			hook("SubagentStop", map[string]any{turnKey: turn, "agent_id": background})
			background = ""
		case strings.HasPrefix(line, "/"):
			// slash commands start no turn
		case line == "block" && answering:
			begin(in)
			ask("Bash", map[string]any{"command": "date"})
		case line == "block2" && answering:
			// Claude Code reads files at once, and asks about each read
			// outside the project in a dialog of its own.
			begin(in)
			ask("Read", map[string]any{"file_path": "/etc/hostname"}, map[string]any{"file_path": "/etc/os-release"})
		case line == "ask" && answering:
			begin(in)
			ask("AskUserQuestion", map[string]any{"questions": []map[string]any{{"question": "Pick a color", "options": []map[string]string{{"label": "red"}, {"label": "blue"}}}}})
		case line == "plan" && answering:
			// Plan mode writes the plan to its file, then asks to approve it:
			// Claude Code hands the hook the file's plan and path.
			begin(in)
			file := filepath.Join(cwd, session+".plan.md")
			_ = os.WriteFile(file, []byte(plan), 0o600)
			ask("ExitPlanMode", map[string]any{"plan": plan, "planFilePath": file})
		case (line == "block" || line == "block-pi" && agent == "pi") && piLike(agent):
			// An extension's dialog in Pi, an approval in oh-my-pi, about a
			// call that started, open until the next line answers it.
			begin(in)
			p := &prompt{tool: "bash", call: fmt.Sprintf("u%d", n)}
			dialogs = append(dialogs, p)
			call := map[string]any{turnKey: turn, "tool_name": p.tool, "tool_use_id": p.call}
			hook(ev.toolStart, call)
			if line == "block-pi" {
				call["prompt_id"] = piDialogID
			}
			hook(ev.ask, call)
		case line == "block":
			hook("PermissionRequest", map[string]any{turnKey: fmt.Sprintf("t%d", n), "tool_name": "Bash"})
		case asksFor(line, "sleep"):
			// Lasts a minute unless "/end" or an interrupt ends it.
			begin(in)
			update(wordsAfter(line, "sleep"))
			ends = time.After(time.Minute)
		case agent == "claude" && asksFor(line, "background"):
			backgroundTurn(in)
		case strings.HasPrefix(lastLine(line), "tmag "):
			toolTurn(in, lastLine(line))
		case agent == "agy" && lastLine(line) == "subagent":
			begin(in)
			agy.spawn()
			ends = time.After(time.Duration(turnMS) * time.Millisecond)
		default:
			begin(in)
			ends = time.After(time.Duration(turnMS) * time.Millisecond)
		}
	}
	if first != "" && !picking {
		ms, _ := strconv.Atoi(os.Getenv("FAKE_FIRST_MS"))
		time.Sleep(time.Duration(ms) * time.Millisecond)
		handle(keyInput{line: first})
	}
loop:
	// A program's prompt ends the agent with its turn.
	for !printing || ends != nil {
		select {
		case in, ok := <-input:
			switch {
			case !ok && printing:
				input = nil // a program may give it nothing to read
			case !ok:
				break loop
			case in.escape && ends != nil:
				// Claude Code reports an interrupt to no hook; Codex does,
				// and Pi and oh-my-pi end the turn aborted. Antigravity CLI
				// reports none either, and puts what waited for the turn
				// back in its prompt box, unsent.
				ends, allowed = nil, nil
				writeStatus("idle", "")
				record("interrupted")
				switch {
				case agent == "codex" || declared:
					hook("Interrupt", map[string]any{turnKey: turn})
				case piLike(agent):
					stopped(turn, "aborted")
				case agent == "agy":
					agy.cancel()
					for _, w := range waiting {
						record("draft " + w.line)
					}
					waiting = nil
				}
			case in.escape:
				record("escape")
			case ends != nil && in.line == "/end":
				// The turn ends as its time running out would.
				record(in.line)
				ends = nil
				end()
			case ends != nil && strings.HasPrefix(in.line, "/say "):
				record(in.line)
				update(strings.TrimPrefix(in.line, "/say "))
			case ends == nil && in.line == "/end" && agy.sub != "":
				// The subagent ends, and its message starts a turn.
				record(in.line)
				turn, asked = agy.reap(), agySubagentDone
				ends = time.After(time.Duration(turnMS) * time.Millisecond)
			case ends == nil && in.line == "/quit":
				record(in.line)
				break loop
			case ends != nil:
				waiting = append(waiting, in)
			default:
				handle(in)
			}
		case <-ends:
			ends = nil
			end()
		case m := <-messages:
			if m.interrupt {
				switch {
				case m.session != session:
					m.done <- errInboxChanged
				case ends == nil:
					m.done <- errInboxIdle
				default:
					ends, dialogs, allowed = nil, nil, nil
					record("interrupted")
					switch {
					case piLike(agent):
						stopped(turn, "aborted")
					case declared:
						hook("Interrupt", map[string]any{turnKey: turn})
					}
					m.done <- nil
				}
				continue
			}
			if m.answer {
				if len(dialogs) > 0 {
					settle(dialogs[0], m.allow)
				}
				continue
			}
			if m.name != "" {
				line := "inbox " + m.name
				if m.mode != "" {
					line += " mode=" + m.mode
				}
				if m.session != "" {
					line += " session=" + m.session
				}
				record(line)
			}
			switch {
			case ends != nil || len(dialogs) > 0:
				// Working: the message is read at the agent's next step.
				record("message " + m.text)
				held.given(m.text)
				if agent == "claude" {
					writeQueued(transcript, m)
				}
				if piLike(agent) && os.Getenv("FAKE_STEER") == "1" {
					// A steer starts a second user entry before the run settles.
					writeTurn(agent, session, transcript, turn, "", reply(asked))
					n++
					begin(keyInput{line: m.text})
					ends = time.After(time.Duration(turnMS) * time.Millisecond)
				}
			case strings.HasPrefix(lastLine(m.text), "tmag "):
				n++
				toolTurn(keyInput{line: m.text}, lastLine(m.text))
			case agent == "claude" && asksFor(m.text, "background"):
				n++
				backgroundTurn(keyInput{line: m.text})
			default:
				n++
				begin(keyInput{line: m.text})
				ends = time.After(time.Duration(turnMS) * time.Millisecond)
				if asksFor(m.text, "sleep") {
					// As typed: a minute unless "/end" or an interrupt ends it.
					update(wordsAfter(m.text, "sleep"))
					ends = time.After(time.Minute)
				}
			}
		case d := <-decided:
			// Claude Code ignores what a hook prints once its dialog closed.
			if !slices.Contains(dialogs, d.prompt) || len(d.out) == 0 {
				continue
			}
			var out struct {
				HookSpecificOutput struct {
					Decision struct {
						Behavior     string `json:"behavior"`
						Message      string `json:"message"`
						UpdatedInput struct {
							Answers map[string]string `json:"answers"`
							Plan    string            `json:"plan"`
						} `json:"updatedInput"`
					} `json:"decision"`
				} `json:"hookSpecificOutput"`
			}
			if json.Unmarshal(d.out, &out) != nil {
				continue
			}
			dec := out.HookSpecificOutput.Decision
			got := "hook:" + dec.Behavior
			if dec.Message != "" {
				got += ":" + dec.Message
			}
			for q, a := range dec.UpdatedInput.Answers {
				got += " " + q + "=" + a
			}
			if dec.UpdatedInput.Plan != "" {
				// An approved plan goes on with the plan the decision gives.
				heading, _, _ := strings.Cut(dec.UpdatedInput.Plan, "\n")
				got += " plan=" + heading
			}
			record(got)
			settle(d.prompt, dec.Behavior == "allow")
		}
		for ends == nil && len(waiting) > 0 {
			in := waiting[0]
			waiting = waiting[1:]
			handle(in)
		}
	}
	reason := "other"
	if piLike(agent) {
		reason = "quit"
	}
	if ev.end != "" {
		hook(ev.end, map[string]any{"reason": reason})
	}
}

// reply is the fake's answer to a prompt.
func reply(prompt string) string {
	lines := strings.Split(prompt, "\n")
	return "answered: " + lines[len(lines)-1]
}

// plan is the plan the prompt "plan" asks to have approved, in Markdown.
const plan = "# Fix the parser\n\n1. Read `parse.go`\n2. Fix the off-by-one\n3. Run the tests\n"

// setTitle sets the terminal's title with OSC 0, as the agents do.
func setTitle(title string) { fmt.Printf("\033]0;%s\007", title) }

// task stands for the title Claude Code has a model write from a session's
// first prompt: the prompt's first words.
func task(prompt string) string {
	words := strings.Fields(prompt)
	return strings.Join(words[:min(len(words), 5)], " ")
}

// writeTurn appends a turn's start (its prompt) or its end (its reply) to
// the transcript, in the agent's format.
func writeTurn(agent, session, path, turn, prompt, answer string) {
	var entry map[string]any
	switch {
	case piLike(agent) && answer == "":
		// The session file starts with its header, after oh-my-pi's title.
		if _, err := os.Stat(path); os.IsNotExist(err) {
			if agent == "omp" {
				appendLine(path, map[string]any{"type": "title", "title": ""})
			}
			appendLine(path, map[string]any{"type": "session", "version": 3, "id": session})
		}
		entry = map[string]any{"type": "message", "id": turn, "message": map[string]any{"role": "user", "content": prompt}}
	case piLike(agent):
		entry = map[string]any{"type": "message", "id": "r" + turn, "parentId": turn, "message": map[string]any{"role": "assistant",
			"content": []map[string]string{{"type": "text", "text": answer}}, "stopReason": "stop"}}
	case agent == "claude" && answer == "":
		entry = map[string]any{"type": "user", "promptId": turn, "isSidechain": false, "origin": map[string]string{"kind": "human"},
			"message": map[string]any{"role": "user", "content": prompt}}
	case agent == "claude":
		entry = map[string]any{"type": "assistant", "isSidechain": false, "message": map[string]any{"id": "msg-" + turn, "role": "assistant",
			"model": "fake", "stop_reason": "end_turn", "content": []map[string]string{{"type": "text", "text": answer}}}}
	case answer == "":
		writeCodexInput(path, turn, map[string]any{"type": "UserMessage", "id": "u" + turn,
			"content": []map[string]string{{"type": "text", "text": prompt}}})
		return
	default:
		entry = map[string]any{"type": "event_msg", "payload": map[string]any{"type": "task_complete", "turn_id": turn, "last_agent_message": answer}}
	}
	appendLine(path, entry)
}

func writeCodexInput(path, turn string, item map[string]any) {
	appendLine(path, map[string]any{"type": "event_msg", "payload": map[string]any{"type": "task_started", "turn_id": turn}})
	appendLine(path, map[string]any{"type": "event_msg", "payload": map[string]any{"type": "item_completed", "turn_id": turn, "item": item}})
}

// writeUpdate appends a message the agent writes on its way in turn, which
// calls a tool, to the transcript, in the agent's format, as id.
func writeUpdate(agent, path, turn, id, text string) {
	switch {
	case piLike(agent):
		content := []map[string]any{{"type": "text", "text": text}, {"type": "toolCall", "id": "call-" + id, "name": "bash", "arguments": map[string]any{}}}
		appendLine(path, map[string]any{"type": "message", "id": id, "parentId": turn,
			"message": map[string]any{"role": "assistant", "content": content, "stopReason": "toolUse"}})
	case agent == "claude":
		// Claude Code writes each block of a message on a line of its own.
		for _, block := range []map[string]any{{"type": "text", "text": text}, {"type": "tool_use", "id": "call-" + id, "name": "Bash", "input": map[string]any{}}} {
			appendLine(path, map[string]any{"type": "assistant", "isSidechain": false, "message": map[string]any{"id": "msg-" + id, "role": "assistant",
				"model": "fake", "stop_reason": "tool_use", "content": []map[string]any{block}}})
		}
	default:
		appendLine(path, map[string]any{"type": "event_msg", "payload": map[string]any{"type": "item_completed", "turn_id": turn,
			"item": map[string]any{"type": "AgentMessage", "id": id, "content": []map[string]string{{"type": "Text", "text": text}}, "phase": "commentary"}}})
	}
}

// writeQueued appends a message that reached Claude Code's inbox while a turn
// runs to its transcript, as Claude Code does.
func writeQueued(path string, m message) {
	appendLine(path, map[string]any{"type": "attachment", "isSidechain": false, "attachment": map[string]any{"type": "queued_command",
		"prompt": "<cross-session-message from-name=\"" + m.name + "\">\n" + m.text + "\n</cross-session-message>",
		"origin": map[string]string{"kind": "peer", "name": m.name, "body": m.text}}})
}

// lastTurn is the number of the last turn, named prefix and its number,
// that the transcript at path holds: 0 when it holds none.
func lastTurn(path, prefix string) int {
	b, _ := os.ReadFile(path)
	last := 0
	for _, m := range regexp.MustCompile(`"(?:promptId|turn_id|id)":"`+regexp.QuoteMeta(prefix)+`(\d+)"`).FindAllSubmatch(b, -1) {
		if k, _ := strconv.Atoi(string(m[1])); k > last {
			last = k
		}
	}
	return last
}

// appendLine appends entry to the transcript at path as a JSON line, with
// the time it is written, as the agents write theirs.
func appendLine(path string, entry map[string]any) {
	entry["timestamp"] = time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	b, _ := json.Marshal(entry)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = f.Write(append(b, '\n'))
}

// toolVars are the variables each agent sets for its tools' commands.
var toolVars = map[string]string{"claude": "CLAUDE_CODE_SESSION_ID", "codex": "CODEX_THREAD_ID", "pi": "PI_SESSION_ID", "omp": "PI_SESSION_ID", "agy": "ANTIGRAVITY_CONVERSATION_ID"}

// fakeInbox is the Claude inbox this fake serves, if any, for its Bash tool.
var fakeInbox string

// setEnv replaces key's value in env, so an inherited variable cannot name
// another agent or another inbox.
func setEnv(env []string, key, value string) []string {
	prefix := key + "="
	out := make([]string, 0, len(env)+1)
	for _, e := range env {
		if !strings.HasPrefix(e, prefix) {
			out = append(out, e)
		}
	}
	return append(out, prefix+value)
}

// tool runs tmag as a tool of the session's, a child of the agent's process.
// argvPrompt is the first prompt an agent takes with its command, as `codex
// TASK` and `claude TASK` do: a last argument that is no option. Claude
// Code's background worker (`daemon run`) takes none.
func argvPrompt(args []string) string {
	if len(args) == 0 || args[0] == "daemon" || strings.HasPrefix(args[len(args)-1], "-") {
		return ""
	}
	return args[len(args)-1]
}

// lastLine is a prompt's last line.
func lastLine(prompt string) string { return prompt[strings.LastIndex(prompt, "\n")+1:] }

// asksFor reports whether prompt asks for a turn of word's kind, as "sleep"
// asks for a held turn: word alone or followed by words, on its last line,
// alone or under tmag's first line.
func asksFor(prompt, word string) bool {
	last := lastLine(prompt)
	return last == word || strings.HasPrefix(last, word+" ")
}

// wordsAfter are the words a prompt that asks for a turn of word's kind
// gives after it, which the turn writes as its first update.
func wordsAfter(prompt, word string) string {
	return strings.TrimSpace(strings.TrimPrefix(lastLine(prompt), word))
}

func tool(agent, session string, args []string) (int, string) {
	cmd := exec.Command(os.Getenv("TMAG_BIN"), args...)
	cmd.Env = os.Environ()
	if v := toolVars[agent]; v != "" {
		cmd.Env = setEnv(cmd.Env, v, session)
	}
	if agent == "claude" && fakeInbox != "" {
		cmd.Env = setEnv(cmd.Env, "CLAUDE_CODE_MESSAGING_SOCKET", fakeInbox)
	}
	out, _ := cmd.CombinedOutput()
	return cmd.ProcessState.ExitCode(), string(out)
}

// agyBrain is the directory where Antigravity CLI keeps a conversation's
// files, under the agent's working directory rather than the person's home.
func agyBrain(cwd, conversation string) string {
	return filepath.Join(cwd, ".gemini", "antigravity-cli", "brain", conversation)
}

// agyTranscript is a conversation's transcript, which its hooks name.
func agyTranscript(cwd, conversation string) string {
	return filepath.Join(agyBrain(cwd, conversation), ".system_generated", "logs", "transcript_full.jsonl")
}

// agyArgs reads Antigravity CLI's command line: the prompt -i gives an
// interactive session first or -p runs for a program, and whether it
// resumes a conversation it names.
func agyArgs(args []string) (prompt string, printing, resumed bool) {
	for i, a := range args {
		switch a {
		case "-i", "--prompt-interactive", "-p", "--print", "--prompt":
			if i+1 < len(args) {
				prompt = args[i+1]
			}
			printing = printing || a == "-p" || a == "--print" || a == "--prompt"
		case "--conversation", "-c":
			resumed = true
		}
	}
	return prompt, printing, resumed
}

// agySubagentDone is the message a subagent's end gives the session.
const agySubagentDone = "subagent done"

// agyLog is Antigravity CLI's transcript: one step a line, numbered from 0.
type agyLog struct {
	path  string
	steps int // the steps written, the next one's number
}

// count is the number of steps the transcript holds.
func (l *agyLog) count() int {
	b, _ := os.ReadFile(l.path)
	return bytes.Count(b, []byte("\n"))
}

// step writes a step of typ and status, with fields, as Antigravity CLI
// does: a time in seconds, and the source each type has. It returns the
// step's number.
func (l *agyLog) step(typ, status string, fields map[string]any) int {
	source := map[string]string{"USER_INPUT": "USER_EXPLICIT", "SYSTEM_MESSAGE": "SYSTEM"}[typ]
	if source == "" {
		source = "MODEL"
	}
	entry := withFields(fields, map[string]any{"step_index": l.steps, "source": source, "type": typ, "status": status,
		"created_at": time.Now().UTC().Format(time.RFC3339)})
	b, _ := json.Marshal(entry)
	if err := os.MkdirAll(filepath.Dir(l.path), 0o700); err == nil {
		if f, err := os.OpenFile(l.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600); err == nil {
			_, _ = f.Write(append(b, '\n'))
			f.Close()
		}
	}
	l.steps++
	return l.steps - 1
}

// withFields is fields with more added.
func withFields(fields, more map[string]any) map[string]any {
	out := maps.Clone(fields)
	if out == nil {
		out = map[string]any{}
	}
	maps.Copy(out, more)
	return out
}

// agyConversation is an Antigravity CLI conversation: the execution it
// runs, the tool call that runs in it and the subagent it started, as its
// hooks and its transcript tell of them.
type agyConversation struct {
	session, cwd string
	log          agyLog
	hook         func(event string, extra map[string]any)
	resumed      bool           // its command named it, so its start is never reported
	opened       bool           // it has run an execution
	began        int            // the steps written as the execution began
	invoked      int            // the execution's model calls past its first
	executions   int            // the executions it ended
	calls        int            // the tool calls it made
	calling      map[string]any // the tool call that runs, if any
	sub          string         // the subagent that runs, if any
}

// prompt begins an execution on the person's prompt, written first, and
// reports the conversation's start before its first. Its turn is named by
// the steps past the prompt.
func (a *agyConversation) prompt(text string) string {
	a.log.step("USER_INPUT", "DONE", map[string]any{"content": "<USER_REQUEST>\n" + text + "\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: " +
		time.Now().Format(time.RFC3339) + ".\n</ADDITIONAL_METADATA>"})
	if !a.opened && !a.resumed {
		a.hook("SessionStart", nil)
	}
	a.opened = true
	return a.execute(map[string]any{"lastUserInput": text})
}

// execute begins an execution: its first model call names its turn by the
// steps written so far.
func (a *agyConversation) execute(extra map[string]any) string {
	a.began, a.invoked = a.log.steps, 0
	a.hook("PreInvocation", withFields(extra, map[string]any{"invocationNum": 0, "initialNumSteps": a.began}))
	return strconv.Itoa(a.began)
}

// call has the model write text, if any, and call tool, which runs until
// done ends it.
func (a *agyConversation) call(text, tool string) {
	fields := map[string]any{"model": "fake", "tool_calls": []map[string]any{{"name": tool, "args": map[string]any{}}}}
	if text != "" {
		fields["content"] = text
	}
	step := a.log.step("PLANNER_RESPONSE", "DONE", fields)
	a.calls++
	a.calling = map[string]any{"id": fmt.Sprintf("call-%d", a.calls), "name": tool, "args": map[string]any{}}
	a.hook("PreToolUse", map[string]any{"toolCall": a.calling, "stepIdx": step})
}

// done ends the tool call that runs, if any, and calls the model again.
func (a *agyConversation) done() {
	if a.calling == nil {
		return
	}
	step := a.log.step("GENERIC", "DONE", map[string]any{"content": "Output: done"})
	a.hook("PostToolUse", map[string]any{"toolCall": a.calling, "stepIdx": step, "error": ""})
	a.calling = nil
	a.invoked++
	a.hook("PreInvocation", map[string]any{"invocationNum": a.invoked, "initialNumSteps": a.began})
}

// answer ends the execution with the model's reply, which calls no tool:
// fully idle unless a subagent runs on.
func (a *agyConversation) answer(reply string) {
	a.done()
	a.log.step("PLANNER_RESPONSE", "DONE", map[string]any{"model": "fake", "content": reply})
	a.executions++
	a.hook("Stop", map[string]any{"executionNum": a.executions, "terminationReason": "NO_TOOL_CALL", "error": "", "fullyIdle": a.sub == "", "continuationActive": false})
}

// cancel ends the execution as an interrupt does, reporting nothing: the
// tool call that runs, or else the model's response, is cancelled.
func (a *agyConversation) cancel() {
	if a.calling != nil {
		a.log.step("GENERIC", "CANCELED", nil)
		a.calling = nil
		return
	}
	a.log.step("PLANNER_RESPONSE", "CANCELED", map[string]any{"model": "fake"})
}

// subHook reports an event of the subagent, under its own conversation and
// transcript, rooted at the session's.
func (a *agyConversation) subHook(event string, extra map[string]any) {
	a.hook(event, withFields(extra, map[string]any{"conversationId": a.sub, "transcriptPath": agyTranscript(a.cwd, a.sub),
		"artifactDirectoryPath": agyBrain(a.cwd, a.sub)}))
}

// spawn has the model call invoke_subagent, which starts a subagent and
// returns while it runs on.
func (a *agyConversation) spawn() {
	a.call("", "invoke_subagent")
	a.sub = a.session + "-sub"
	a.subHook("SessionStart", nil)
	a.subHook("PreInvocation", map[string]any{"invocationNum": 0, "initialNumSteps": 1})
	a.done()
}

// reap ends the subagent, whose message then begins an execution of the
// session's: the message, written once the execution began, is its first
// step and names its turn, which reap returns.
func (a *agyConversation) reap() string {
	a.subHook("Stop", map[string]any{"executionNum": 1, "terminationReason": "NO_TOOL_CALL", "error": "", "fullyIdle": true, "continuationActive": false})
	sender := a.session + "/" + a.sub
	a.sub = ""
	turn := a.execute(nil)
	a.log.step("SYSTEM_MESSAGE", "DONE", map[string]any{"content": "The following is a <SYSTEM_MESSAGE> not actually sent by the user. " +
		"It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=" +
		time.Now().UTC().Format(time.RFC3339) + " sender=" + sender + " priority=MESSAGE_PRIORITY_HIGH content=" + agySubagentDone + "\n</SYSTEM_MESSAGE>"})
	return turn
}

// history is the turns a declared agent holds: the prompts each was given
// and the reply that ended it.
type history struct {
	mu    sync.Mutex
	turns []map[string]any
}

func (h *history) begin(turn, prompt string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.turns = append(h.turns, map[string]any{"id": turn, "prompts": []map[string]string{{"text": prompt}}, "reply": ""})
}

// given adds a prompt that arrived while the last turn runs.
func (h *history) given(prompt string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.turns) > 0 {
		last := h.turns[len(h.turns)-1]
		last["prompts"] = append(last["prompts"].([]map[string]string), map[string]string{"text": prompt})
	}
}

// update adds a message the last turn wrote on its way.
func (h *history) update(text string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.turns) > 0 {
		last := h.turns[len(h.turns)-1]
		updates, _ := last["updates"].([]map[string]string)
		last["updates"] = append(updates, map[string]string{"text": text, "at": time.Now().UTC().Format(time.RFC3339Nano)})
	}
}

func (h *history) end(reply string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.turns) > 0 {
		h.turns[len(h.turns)-1]["reply"] = reply
	}
}

// last answers a turns request: the last n turns, oldest first.
func (h *history) last(n int) []byte {
	h.mu.Lock()
	defer h.mu.Unlock()
	turns := h.turns[max(0, len(h.turns)-n):]
	b, _ := json.Marshal(map[string]any{"ok": true, "turns": turns})
	return append(b, '\n')
}

// serveInbox serves the fake's inbox: one line per send or interrupt,
// Claude Code's envelope or the extension's request, and a declared agent's
// turns request. Claude Code answers nothing: it reads the frame to tmag's
// EOF, then closes; the extension answers after taking the text or stopping
// the turn, and a declared agent with the turns it holds.
func serveInbox(ln net.Listener, agent string, messages chan<- message, held *history) {
	for {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		go func() {
			defer conn.Close()
			_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
			r := bufio.NewReader(conn)
			line, err := r.ReadString('\n')
			if err != nil {
				return
			}
			if agent == "claude" {
				var msg struct {
					SessionID string `json:"session_id"`
					Message   struct {
						Content string `json:"content"`
					} `json:"message"`
				}
				if json.Unmarshal([]byte(line), &msg) != nil {
					return
				}
				m := envelope(msg.Message.Content)
				m.session = msg.SessionID
				messages <- m
				// Claude Code closes its side only after tmag's EOF proves
				// the frame was read; closing first fails tmag's half-close
				// on macOS.
				_, _ = io.Copy(io.Discard, r)
				return
			}
			var msg struct {
				Send      string `json:"send"`
				Interrupt bool   `json:"interrupt"`
				Turns     int    `json:"turns"`
				Request   string `json:"request"`
				Decision  *struct {
					Behavior string `json:"behavior"`
				} `json:"decision"`
				Session string `json:"session"`
			}
			if json.Unmarshal([]byte(line), &msg) != nil {
				return
			}
			if msg.Request != "" {
				if agent == "pi" && msg.Request == piDialogID && msg.Session == os.Getenv("FAKE_SESSION") {
					if msg.Decision == nil {
						_, _ = conn.Write([]byte(`{"ok":true,"tool":"confirm","input":{"title":"PrivateMarker"}}` + "\n"))
						return
					}
					if msg.Decision.Behavior == "allow" || msg.Decision.Behavior == "deny" {
						_, _ = conn.Write([]byte("{\"ok\":true}\n"))
						messages <- message{answer: true, allow: msg.Decision.Behavior == "allow"}
						return
					}
				}
				_, _ = conn.Write([]byte(`{"ok":false,"error":"invalid request"}` + "\n"))
				return
			}
			if msg.Turns > 0 && proc.Declarable(agent) {
				if msg.Session != os.Getenv("FAKE_SESSION") {
					_, _ = conn.Write([]byte(`{"ok":false,"refused":"changed","error":"this agent now serves another session"}` + "\n"))
					return
				}
				_, _ = conn.Write(held.last(msg.Turns))
				return
			}
			if msg.Interrupt {
				done := make(chan error, 1)
				messages <- message{interrupt: true, session: msg.Session, done: done}
				if os.Getenv("FAKE_INBOX_DROP") == "1" {
					return
				}
				if err := <-done; err != nil {
					reason := ""
					switch {
					case errors.Is(err, errInboxChanged):
						reason = "changed"
					case errors.Is(err, errInboxIdle):
						reason = "idle"
					}
					reply, _ := json.Marshal(map[string]any{"ok": false, "refused": reason, "error": err.Error()})
					_, _ = conn.Write(append(reply, '\n'))
					return
				}
				_, _ = conn.Write([]byte("{\"ok\":true}\n"))
				return
			}
			messages <- message{text: msg.Send}
			if os.Getenv("FAKE_INBOX_DROP") == "1" {
				return
			}
			_, _ = conn.Write([]byte("{\"ok\":true}\n"))
		}()
	}
}

// envelope reads the attributes and text of Claude Code's cross-session
// envelope, as tmag writes them.
var envelopeAttr = regexp.MustCompile(`([a-z][a-z-]*)="([^"]*)"`)

func envelope(content string) message {
	rest, ok := strings.CutPrefix(content, `<cross-session-message`)
	if !ok {
		return message{text: content}
	}
	attrs, body, ok := strings.Cut(rest, ">\n")
	if !ok {
		return message{text: content}
	}
	m := message{}
	for _, a := range envelopeAttr.FindAllStringSubmatch(attrs, -1) {
		switch a[1] {
		case "from-name":
			m.name = a[2]
		case "from-mode":
			m.mode = a[2]
		}
	}
	text, ok := strings.CutSuffix(body, "\n</cross-session-message>")
	if !ok {
		text = body
	}
	m.text = text
	return m
}

// claudeStatus names Claude Code's status file for this process, and the
// process's start as Claude Code 2.1.332 writes its own there: /proc's start
// time on Linux, which tmag's process table reads too, and elsewhere ps's
// lstart in the C locale and UTC, trimmed, where tmag reads ps in its own
// locale and time zone.
func claudeStatus() (path, start string, ok bool) {
	dir := os.Getenv("CLAUDE_CONFIG_DIR")
	if dir == "" {
		dir = filepath.Join(os.Getenv("HOME"), ".claude")
	}
	if !filepath.IsAbs(dir) {
		return "", "", false
	}
	if runtime.GOOS == "linux" {
		tb, err := proc.Snapshot(context.Background())
		if err != nil {
			return "", "", false
		}
		self, found := tb.Get(os.Getpid())
		start = self.Start
		ok = found
	} else {
		ps := exec.Command("ps", "-o", "lstart=", "-p", strconv.Itoa(os.Getpid()))
		ps.Env = append(os.Environ(), "LC_ALL=C", "TZ=UTC")
		out, err := ps.Output()
		start, ok = strings.TrimSpace(string(out)), err == nil
	}
	if !ok || start == "" {
		return "", "", false
	}
	return filepath.Join(dir, "sessions", fmt.Sprint(os.Getpid())+".json"), start, true
}

// prompt is a permission dialog of a tool call, and the answer hook that
// waits beside it, once it runs.
type prompt struct {
	tool, call string
	hook       *os.Process
}

// decision is what an answer hook printed for a dialog.
type decision struct {
	prompt *prompt
	out    []byte
}

// claudePaste is a prompt pasted whole as Claude Code 2.1.337 writes it in
// its transcript: a paste it folds in its prompt box, one of more than 800
// characters or 2 line breaks, between tags that name it with the
// session's random id.
func claudePaste(prompt string) string {
	if utf8.RuneCountInString(prompt) <= 800 && strings.Count(prompt, "\n") <= 2 {
		return prompt
	}
	if !strings.HasSuffix(prompt, "\n") {
		prompt += "\n"
	}
	return "\n\n<pasted_content id=\"" + pasteID + "\">\n" + prompt + "</pasted_content id=\"" + pasteID + "\">\n"
}

// keyInput is a line typed or pasted into the agent, or the Escape key.
type keyInput struct {
	line   string
	pasted bool
	escape bool
}

// Bracketed paste brackets what tmux pastes, when the program asks for it.
const (
	pasteStart = "\x1b[200~"
	pasteEnd   = "\x1b[201~"
)

// readInput delivers the terminal's input, a paste as one input. By default
// the terminal is left in canonical mode and delivers lines. With keys set it
// reads keys as they come, like a TUI: Escape alone, Enter ending a line,
// Ctrl+D ending input.
func readInput(keys bool) <-chan keyInput {
	ch := make(chan keyInput)
	go func() {
		defer close(ch)
		if !keys {
			sc := bufio.NewScanner(os.Stdin)
			var paste []string
			pasting := false
			for sc.Scan() {
				line := sc.Text()
				if i := strings.Index(line, pasteStart); i >= 0 {
					line, pasting = line[:i]+line[i+len(pasteStart):], true
				}
				if !pasting {
					ch <- keyInput{line: line}
					continue
				}
				if i := strings.Index(line, pasteEnd); i >= 0 {
					paste = append(paste, line[:i]+line[i+len(pasteEnd):])
					ch <- keyInput{line: strings.Join(paste, "\n"), pasted: true}
					paste, pasting = nil, false
					continue
				}
				paste = append(paste, line)
			}
			return
		}
		stty := exec.Command("stty", "-icanon", "-echo", "min", "1", "time", "0")
		stty.Stdin = os.Stdin
		if err := stty.Run(); err != nil {
			return
		}
		r := bufio.NewReader(os.Stdin)
		var line []byte
		pasting, pasted := false, false
		for {
			b, err := r.ReadByte()
			switch {
			case err != nil || b == 0x04:
				return
			case b == 0x1b && r.Buffered() >= len(pasteStart)-1:
				// A sequence, not the Escape key: tmux writes it whole.
				seq, _ := r.Peek(len(pasteStart) - 1)
				switch "\x1b" + string(seq) {
				case pasteStart:
					pasting, pasted = true, true
				case pasteEnd:
					pasting = false
				default:
					ch <- keyInput{escape: true}
					continue
				}
				_, _ = r.Discard(len(seq))
			case b == 0x1b:
				ch <- keyInput{escape: true}
			case (b == '\n' || b == '\r') && pasting:
				line = append(line, '\n')
			case b == '\n' || b == '\r':
				ch <- keyInput{line: string(line), pasted: pasted}
				line, pasted = line[:0], false
			default:
				line = append(line, b)
			}
		}
	}()
	return ch
}

// daemon imitates Codex's app-server daemon, which runs every thread's hooks
// and serves its control socket.
func daemon() {
	d := &fakeDaemon{status: map[string]string{}, turns: map[string]string{}, stops: map[string]*time.Timer{},
		approvals: map[int]approval{}, watchers: map[string]map[*svctest.Conn]bool{}}
	d.turnMS, _ = strconv.Atoi(os.Getenv("FAKE_TURN_MS"))
	d.calls = map[[2]string]string{}
	d.cwd, _ = os.Getwd()
	go d.serve()
	if session := os.Getenv("FAKE_SESSION"); session != "" && os.Getenv("FAKE_HOOKS") == "1" {
		d.hook(map[string]any{"hook_event_name": "SessionStart", "session_id": session, "source": "startup"})
	}
	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for sc.Scan() {
		var payload map[string]any
		if json.Unmarshal(sc.Bytes(), &payload) != nil {
			fmt.Println("ran")
			continue
		}
		if list, ok := payload["tool"].([]any); ok {
			// Unlocked: the command may call the daemon's own socket.
			var args []string
			for _, a := range list {
				args = append(args, fmt.Sprint(a))
			}
			thread, _ := payload["session_id"].(string)
			code, out := tool("codex", thread, args)
			b, _ := json.Marshal(map[string]any{"code": code, "out": out})
			fmt.Println(string(b))
			continue
		}
		d.hook(payload)
		fmt.Println("ran")
	}
	// A daemon outlives its clients; stay until killed.
	select {}
}

// rollout is where the daemon keeps a thread's rollout.
func (d *fakeDaemon) rollout(thread string) string {
	return filepath.Join(d.cwd, thread+".rollout.jsonl")
}

type fakeDaemon struct {
	mu     sync.Mutex // one hook at a time, as the state it keeps
	cwd    string
	turnMS int
	n      int
	status map[string]string      // thread id → idle or active
	turns  map[string]string      // thread id → its active turn
	stops  map[string]*time.Timer // thread id → the end of its running turn
	// approvals wait for a client's answer, by request id; watchers are the
	// connections joined to each thread.
	approvals map[int]approval
	watchers  map[string]map[*svctest.Conn]bool
	requests  int
	// calls are the last call each thread started of each tool, which its
	// next approval of the tool is about.
	calls map[[2]string]string
}

// approval is an approval request of the daemon's.
type approval struct {
	thread, turn, tool, call, method string
}

// hook runs `tmag hook codex` for payload as the daemon's child, and keeps
// the thread's status as the daemon would.
func (d *fakeDaemon) hook(payload map[string]any) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.run(payload)
}

func (d *fakeDaemon) run(payload map[string]any) {
	thread, _ := payload["session_id"].(string)
	if _, ok := payload["cwd"]; !ok {
		payload["cwd"] = d.cwd
	}
	if _, ok := payload["transcript_path"]; !ok {
		payload["transcript_path"] = d.rollout(thread)
	}
	b, _ := json.Marshal(payload)
	cmd := exec.Command(os.Getenv("TMAG_BIN"), "hook", "codex")
	cmd.Stdin = strings.NewReader(string(b))
	_ = cmd.Run()
	turn, _ := payload["turn_id"].(string)
	switch payload["hook_event_name"] {
	case "SessionStart", "Stop", "Interrupt":
		d.status[thread] = "idle"
		delete(d.turns, thread)
	case "UserPromptSubmit", "PreModelRequest":
		d.status[thread], d.turns[thread] = "active", turn
	case "PreToolUse":
		tool, _ := payload["tool_name"].(string)
		d.calls[[2]string{thread, tool}], _ = payload["tool_use_id"].(string)
	case "PermissionRequest":
		// No hook decided it: the daemon asks its clients.
		tool, _ := payload["tool_name"].(string)
		method := "item/fileChange/requestApproval"
		if tool == "Bash" {
			method = "item/commandExecution/requestApproval"
		}
		d.requests++
		a := approval{thread: thread, turn: turn, tool: tool, call: d.calls[[2]string{thread, tool}], method: method}
		d.approvals[d.requests] = a
		for c := range d.watchers[thread] {
			d.ask(c, d.requests, a)
		}
	}
}

func (d *fakeDaemon) ask(c *svctest.Conn, id int, a approval) {
	_ = c.Send(map[string]any{"id": id, "method": a.method, "params": map[string]any{
		"threadId": a.thread, "turnId": a.turn, "itemId": a.call, "command": "date",
	}})
}

// serve answers the control socket at $CODEX_HOME/app-server-control.
func (d *fakeDaemon) serve() {
	// Like Codex, listen on a short path and link it from CODEX_HOME.
	dir, err := os.MkdirTemp(os.Getenv("TMUX_TMPDIR"), "fake-daemon")
	if err != nil {
		return
	}
	real := filepath.Join(dir, "control.sock")
	ln, err := net.Listen("unix", real)
	if err != nil {
		return
	}
	sock := codexsvc.Socket()
	_ = os.MkdirAll(filepath.Dir(sock), 0o700)
	_ = os.Remove(sock)
	if os.Symlink(real, sock) != nil {
		return
	}
	for {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		go func() {
			c, err := svctest.Accept(conn)
			if err != nil {
				conn.Close()
				return
			}
			defer func() {
				c.Close()
				d.mu.Lock()
				defer d.mu.Unlock()
				for _, w := range d.watchers {
					delete(w, c)
				}
			}()
			for {
				m, err := c.Read()
				if err != nil {
					return
				}
				d.answer(c, m)
			}
		}()
	}
}

func (d *fakeDaemon) answer(c *svctest.Conn, m svctest.Message) {
	var p struct {
		ThreadID   string `json:"threadId"`
		TurnID     string `json:"turnId"`
		ToolOutput *struct {
			Namespace, Name, Kind, Output string
			Retain                        bool
		} `json:"toolOutput"`
		Input          []struct{ Type, Text string } `json:"input"`
		ExpectedTurnID string                        `json:"expectedTurnId"`
	}
	if err := json.Unmarshal(m.Params, &p); err != nil && m.Method != "" {
		_ = c.Fail(m.ID, err.Error())
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	switch m.Method {
	case "":
		d.decided(m)
	case "thread/resume":
		if d.status[p.ThreadID] == "" {
			_ = c.Fail(m.ID, "no rollout found for thread id "+p.ThreadID)
			return
		}
		if d.watchers[p.ThreadID] == nil {
			d.watchers[p.ThreadID] = map[*svctest.Conn]bool{}
		}
		d.watchers[p.ThreadID][c] = true
		_ = c.Reply(m.ID, map[string]any{"thread": map[string]any{"id": p.ThreadID}})
		for id, a := range d.approvals {
			if a.thread == p.ThreadID {
				d.ask(c, id, a)
			}
		}
	case "thread/unsubscribe":
		delete(d.watchers[p.ThreadID], c)
		_ = c.Reply(m.ID, map[string]string{"status": "unsubscribed"})
	case "initialize":
		_ = c.Reply(m.ID, map[string]string{"userAgent": "fake"})
	case "thread/read":
		st := d.status[p.ThreadID]
		if st == "" {
			st = "notLoaded"
		}
		_ = c.Reply(m.ID, map[string]any{"thread": map[string]any{"id": p.ThreadID, "status": map[string]string{"type": st}}})
	case "turn/start":
		output := p.ToolOutput
		var prompt string
		switch {
		case output == nil && len(p.Input) == 1 && p.Input[0].Type == "text":
			prompt = p.Input[0].Text
		case output != nil && p.Input != nil && len(p.Input) == 0 && output.Namespace == "tmag" &&
			output.Name == "send" && output.Kind == "delegation" && output.Retain:
			prompt = output.Output
		default:
			_ = c.Fail(m.ID, "expected text input or a retained tmag delegation")
			return
		}
		d.record(p.ThreadID, prompt)
		if turn, busy := d.turns[p.ThreadID]; busy {
			_ = c.Reply(m.ID, map[string]any{"turn": map[string]string{"id": turn}}) // joins the active turn
			return
		}
		d.n = max(d.n, lastTurn(d.rollout(p.ThreadID), "turn-")) + 1
		thread, turn := p.ThreadID, fmt.Sprintf("turn-%d", d.n)
		if output != nil {
			writeCodexInput(d.rollout(thread), turn, map[string]any{"type": "FunctionCallOutput", "id": "fco_" + turn,
				"namespace": output.Namespace, "name": output.Name, "kind": output.Kind, "output": prompt})
			d.run(map[string]any{"hook_event_name": "PreModelRequest", "session_id": thread, "turn_id": turn, "kind": "sampling"})
		} else {
			writeTurn("codex", thread, d.rollout(thread), turn, prompt, "")
			d.run(map[string]any{"hook_event_name": "UserPromptSubmit", "session_id": thread, "turn_id": turn})
		}
		_ = c.Reply(m.ID, map[string]any{"turn": map[string]string{"id": turn}})
		stop := func() {
			if d.turns[thread] == turn {
				writeTurn("codex", thread, d.rollout(thread), turn, "", reply(prompt))
				d.run(map[string]any{"hook_event_name": "Stop", "session_id": thread, "turn_id": turn})
			}
		}
		if d.turnMS <= 0 {
			stop()
			return
		}
		d.stops[thread] = time.AfterFunc(time.Duration(d.turnMS)*time.Millisecond, func() {
			d.mu.Lock()
			defer d.mu.Unlock()
			stop()
		})
	case "turn/steer":
		if p.ToolOutput != nil || len(p.Input) != 1 || p.Input[0].Type != "text" {
			_ = c.Fail(m.ID, "expected text input for steer")
			return
		}
		current, busy := d.turns[p.ThreadID]
		if !busy || current != p.ExpectedTurnID {
			_ = c.Fail(m.ID, fmt.Sprintf("expected active turn id %s but found %s", p.ExpectedTurnID, current))
			return
		}
		d.record(p.ThreadID, p.Input[0].Text)
		_ = c.Reply(m.ID, map[string]string{"turnId": current})
	case "turn/interrupt":
		if d.turns[p.ThreadID] != p.TurnID {
			_ = c.Fail(m.ID, fmt.Sprintf("expected active turn id %s but found %s", p.TurnID, d.turns[p.ThreadID]))
			return
		}
		if t := d.stops[p.ThreadID]; t != nil {
			t.Stop()
		}
		d.run(map[string]any{"hook_event_name": "Interrupt", "session_id": p.ThreadID, "turn_id": p.TurnID})
		_ = c.Reply(m.ID, map[string]any{})
	default:
		_ = c.Fail(m.ID, "unknown method "+m.Method)
	}
}

// record writes what the daemon received for a thread to FAKE_OUT.
func (d *fakeDaemon) record(thread, prompt string) {
	out := os.Getenv("FAKE_OUT")
	if out == "" {
		return
	}
	f, err := os.OpenFile(out, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	fmt.Fprintf(f, "%s %s\n", thread, prompt)
}

// decided takes a client's answer to an approval: the first one wins, the
// call runs or the agent moves on, and every watcher learns it is resolved.
func (d *fakeDaemon) decided(m svctest.Message) {
	var id int
	var result struct {
		Decision string `json:"decision"`
	}
	if json.Unmarshal(m.ID, &id) != nil || json.Unmarshal(m.Result, &result) != nil {
		return
	}
	a, ok := d.approvals[id]
	if !ok {
		return // answered already
	}
	delete(d.approvals, id)
	if result.Decision == "accept" {
		d.run(map[string]any{"hook_event_name": "PostToolUse", "session_id": a.thread, "turn_id": a.turn, "tool_name": a.tool, "tool_use_id": a.call})
	} else {
		d.run(map[string]any{"hook_event_name": "PreModelRequest", "session_id": a.thread, "turn_id": a.turn})
	}
	for c := range d.watchers[a.thread] {
		_ = c.Send(map[string]any{"method": "serverRequest/resolved", "params": map[string]any{"threadId": a.thread, "requestId": id}})
	}
}

// hostCLI imitates the agent's own command line for tmag setup and doctor.
func hostCLI(args []string) {
	if args[0] == "--version" {
		// Pi, oh-my-pi and Antigravity CLI are known by their version lines.
		version, ok := map[string]string{"pi": "1.5.0", "omp": "omp/18.18.6", "agy": "1.5.25"}[filepath.Base(os.Args[0])]
		if !ok {
			version = "fake 1.0"
		}
		fmt.Println(version)
		return
	}
	if len(args) >= 2 && args[1] == "list" {
		list, empty := os.Getenv("FAKE_PLUGIN_LIST"), "[]"
		if filepath.Base(os.Args[0]) == "omp" {
			list, empty = os.Getenv("FAKE_OMP_PLUGIN_LIST"), `{"npm":[]}`
		}
		if list == "" {
			list = empty
		}
		fmt.Println(list)
		return
	}
	f, err := os.OpenFile(os.Getenv("FAKE_PLUGIN_LOG"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		os.Exit(1)
	}
	defer f.Close()
	fmt.Fprintln(f, filepath.Base(os.Args[0])+" "+strings.Join(args, " "))
}
