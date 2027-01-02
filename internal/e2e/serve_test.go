package e2e

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/auth"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/query"
)

var serveAddress = regexp.MustCompile(`http://(127\.0\.0\.1:\d+)/v2/info`)

// served opens tmag serve in a window of the harness's server, as prefix +
// M-r does, and returns its address.
func served(h *harness) string {
	h.t.Helper()
	h.tmux("set-option", "-g", "@tmag-serve", "--addr 127.0.0.1:0")
	if r := h.tmag("", "serve", "--open", "--server", h.name); r.code != 0 {
		h.t.Fatalf("serve --open: %d %s", r.code, r.out)
	}
	var base string
	h.eventually("serve's address in tmux", func() bool {
		base = h.tmux("show-option", "-gqv", "@tmag_api_addr")
		return base != ""
	})
	return base
}

// serving opens tmag serve as served does and returns how to call it on an
// owner's credential: a method, a path and a JSON body give the response's
// status and body, or 0 and the error that kept it from coming, so that any
// goroutine may call it.
func serving(h *harness) func(method, path, body string) (int, string) {
	h.t.Helper()
	base := served(h)
	issued, err := auth.Store{Dir: os.Getenv("TMAG_AUTH_DIR")}.Issue(context.Background(), "e2e client", 0)
	if err != nil {
		h.t.Fatal(err)
	}
	client := &http.Client{Timeout: time.Minute}
	return func(method, path, body string) (int, string) {
		req, err := http.NewRequest(method, base+path, strings.NewReader(body))
		if err != nil {
			return 0, err.Error()
		}
		req.Header.Set("Authorization", "Bearer "+issued.Token)
		if method == http.MethodPost {
			req.Header.Set("Content-Type", "application/json")
		}
		res, err := client.Do(req)
		if err != nil {
			return 0, err.Error()
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(b)
	}
}

// prefix + M-r serves the page whose directory @tmag-serve names beside the
// API, and the page shows the person a session's pane in their terminal.
func TestServeGivesThePageAndJumps(t *testing.T) {
	h := start(t)
	pane := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA, "FAKE_HOOKS": "1"}, filepath.Join(bin, "claude"))
	h.waitPane(pane, "idle", "process")
	web := filepath.Join(h.dir, "web")
	if err := os.MkdirAll(web, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(web, "index.html"), []byte("<!doctype html>the page"), 0o644); err != nil {
		t.Fatal(err)
	}
	h.tmux("set-option", "-g", "@tmag-serve", "--addr 127.0.0.1:0 --page web")
	if r := h.tmag("", "serve", "--open", "--server", h.name); r.code != 2 || !strings.Contains(r.out, "absolute directory") {
		t.Fatalf("a relative page directory: %d %s", r.code, r.out)
	}
	h.tmux("set-option", "-g", "@tmag-serve", "--addr 127.0.0.1:0 --page "+web)
	if r := h.tmag("", "serve", "--open", "--server", h.name); r.code != 0 {
		t.Fatalf("serve --open: %d %s", r.code, r.out)
	}
	var base string
	h.eventually("serve's address in tmux", func() bool {
		base = h.tmux("show-option", "-gqv", "@tmag_api_addr")
		return base != ""
	})
	h.eventually("where the page is", func() bool {
		return strings.Contains(h.tmux("capture-pane", "-p", "-J", "-t", "tmag-api"), base+"/ serves the page in "+web)
	})
	get := func(path, token string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, base+path, nil)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(b)
	}
	if code, body := get("/", ""); code != http.StatusOK || body != "<!doctype html>the page" {
		t.Fatalf("the page: %d %s", code, body)
	}
	if code, _ := get("/v2/list", ""); code != http.StatusUnauthorized {
		t.Fatalf("the API without a credential: %d", code)
	}
	issued, err := auth.Store{Dir: os.Getenv("TMAG_AUTH_DIR")}.Issue(context.Background(), "e2e client", 0)
	if err != nil {
		t.Fatal(err)
	}
	act := func(body string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(http.MethodPost, base+"/v2/act", strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+issued.Token)
		req.Header.Set("Content-Type", "application/json")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(b)
	}
	if code, body := get("/v2/info", issued.Token); code != http.StatusOK {
		t.Fatalf("info: %d %s", code, body)
	}
	if code, body := act(`{"verb":"jump","target":"` + sidA + `"}`); code != 422 || !strings.Contains(body, `"code":"not_found"`) {
		t.Fatalf("a jump with no client attached: %d %s", code, body)
	}
	if runtime.GOOS != "linux" {
		t.Log("attaching a client needs util-linux script")
		return
	}
	h.tmux("select-window", "-t", "tmag-api")
	client := exec.Command("script", "-qfc", "tmux -L "+h.name+" attach -t main", "/dev/null")
	client.Env = append(os.Environ(), "TERM=xterm-256color")
	if err := client.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = client.Process.Kill()
		_ = client.Wait()
	})
	h.eventually("an attached client", func() bool { return h.tmux("list-clients") != "" })
	code, body := act(`{"verb":"jump","target":"` + sidA + `"}`)
	var doc struct {
		Client string `json:"client"`
		Pane   struct {
			ID string `json:"id"`
		} `json:"pane"`
	}
	if code != http.StatusOK || json.Unmarshal([]byte(body), &doc) != nil || doc.Pane.ID != pane || doc.Client == "" {
		t.Fatalf("jump: %d %s", code, body)
	}
	if got := clientPane(h, doc.Client); got != pane {
		t.Fatalf("the client shows %s after the jump to %s", got, pane)
	}
}

// The local HTTP contract uses the common gates with authenticated owner authority.
func TestServeCarriesOwnerVerbs(t *testing.T) {
	h := start(t)
	out := filepath.Join(h.dir, "received")
	pane := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA, "FAKE_OUT": out, "FAKE_HOOKS": "1", "FAKE_ANSWER": "1"}, filepath.Join(bin, "claude"))
	h.waitPane(pane, "idle", "process")

	h.tmux("set-option", "-g", "@tmag-serve", "--origin *")
	if r := h.tmag("", "serve", "--open", "--server", h.name); r.code != 2 {
		t.Fatalf("invalid endpoint configuration accepted: %d", r.code)
	}
	h.tmux("set-option", "-g", "@tmag-serve", "--addr 127.0.0.1:0 --host box.example.ts.net")
	if r := h.tmag("", "serve", "--open", "--server", h.name); r.code != 0 {
		t.Fatalf("serve --open: %d %s", r.code, r.out)
	}
	windows := func() []string {
		var ids []string
		for _, line := range strings.Split(h.tmux("list-windows", "-a", "-F", "#{window_id} #{@tmag_serve}"), "\n") {
			if id, mark, _ := strings.Cut(line, " "); mark != "" {
				ids = append(ids, id)
			}
		}
		return ids
	}
	if len(windows()) != 1 {
		t.Fatalf("serve windows = %v", windows())
	}
	window := windows()[0]
	var addr string
	h.eventually("serve's address", func() bool {
		m := serveAddress.FindStringSubmatch(h.tmux("capture-pane", "-p", "-t", window))
		if m != nil {
			addr = m[1]
		}
		return addr != ""
	})
	store := auth.Store{Dir: os.Getenv("TMAG_AUTH_DIR")}
	issued, err := store.Issue(context.Background(), "e2e client", 0)
	if err != nil {
		t.Fatal(err)
	}
	token := issued.Token
	base := "http://" + addr
	h.eventually("API address in tmux", func() bool { return h.tmux("show-option", "-gqv", "@tmag_api_addr") == base })
	// Pressing the key again shows where it runs.
	if r := h.tmag("", "serve", "--open", "--server", h.name); r.code != 0 || len(windows()) != 1 {
		t.Fatalf("a second serve --open: %d %s, windows %v", r.code, r.out, windows())
	}

	client := &http.Client{Timeout: 30 * time.Second}
	call := func(method, path, body string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(method, base+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		if method == http.MethodPost {
			req.Header.Set("Content-Type", "application/json")
		}
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(b)
	}

	// info says whether serve's tmux server tells the person of alerts away
	// from the terminal, never with what.
	tells := func() bool {
		t.Helper()
		var info struct{ Notify *bool }
		if code, body := call(http.MethodGet, "/v2/info", ""); code != http.StatusOK || json.Unmarshal([]byte(body), &info) != nil ||
			info.Notify == nil || strings.Contains(body, "secret-topic") {
			t.Fatalf("info: %d %s", code, body)
		}
		return *info.Notify
	}
	if tells() {
		t.Fatal("info says alerts reach the person, with no @tmag-notify set")
	}
	h.tmux("set-option", "-g", "@tmag-notify", ": a-secret-topic")
	h.tmux("set-option", "-g", "@tmag-alert", "blocked,finished")
	if !tells() {
		t.Fatal("info says no alert reaches the person, with @tmag-notify set")
	}
	h.tmux("set-option", "-g", "@tmag-alert", "off")
	if tells() {
		t.Fatal("info says alerts reach the person, with @tmag-alert off")
	}
	h.tmux("set-option", "-gu", "@tmag-notify")
	h.tmux("set-option", "-gu", "@tmag-alert")

	// The stream carries the single local instance snapshot.
	watch, _ := http.NewRequest(http.MethodGet, base+"/v2/watch", nil)
	watch.Header.Set("Authorization", "Bearer "+token)
	res, err := client.Do(watch)
	if err != nil {
		t.Fatal(err)
	}
	frames := make(chan string, 16)
	go func() {
		sc := bufio.NewScanner(res.Body)
		sc.Buffer(make([]byte, 64<<10), 16<<20)
		for sc.Scan() {
			if line, ok := strings.CutPrefix(sc.Text(), "data: "); ok {
				frames <- line
			}
		}
		close(frames)
	}()
	snapshot := ""
	for deadline := time.After(10 * time.Second); snapshot == ""; {
		select {
		case f := <-frames:
			if strings.Contains(f, `"type":"snapshot"`) {
				snapshot = f
			}
		case <-deadline:
			t.Fatal("no snapshot on the stream")
		}
	}
	if !strings.Contains(snapshot, `"type":"snapshot"`) || !strings.Contains(snapshot, sidA) {
		t.Fatalf("snapshot = %s", snapshot)
	}
	res.Body.Close()

	// An owner action records its admitted credential, with no agent identity.
	if code, body := call(http.MethodPost, "/v2/act", `{"verb":"send","target":"`+sidA+`","text":"from the phone"}`); code != http.StatusOK || !strings.Contains(body, `"via":"pane"`) {
		t.Fatalf("send: %d %s", code, body)
	}
	h.eventually("the agent receives the prompt", func() bool {
		got, _ := os.ReadFile(out)
		return strings.Contains(string(got), "from the phone")
	})
	h.waitSession(sidA, "idle")
	var sent eventlog.Event
	for _, e := range h.events(sidA) {
		if e.Event == eventlog.Send {
			sent = e
		}
	}
	if sent.Credential != issued.ID || sent.By != nil {
		t.Fatalf("Send event = %+v", sent)
	}
	h.eventually("the reply on the page", func() bool {
		code, body := call(http.MethodGet, "/v2/read?target="+sidA+"&last=1", "")
		return code == http.StatusOK && strings.Contains(body, `"text":"answered: from the phone`)
	})
	if code, body := call(http.MethodGet, "/v2/read?target="+sidA+"&turns=1", ""); code != http.StatusOK ||
		!strings.Contains(body, `"prompts":[{"text":"from the phone","at":"`) || !strings.Contains(body, `"}],"reply":"answered: from the phone"`) {
		t.Fatalf("the turn on the page: %d %s", code, body)
	}
	turn, _ := h.sessionOf(sidA)
	if code, body := call(http.MethodGet, "/v2/read?target="+sidA+"&turn="+turn.Turn, ""); code != http.StatusOK ||
		!strings.Contains(body, `"turns":[{"id":"`+turn.Turn+`","prompts":[{"text":"from the phone","at":"`) ||
		!strings.Contains(body, `"}],"reply":"answered: from the phone","since":"`) {
		t.Fatalf("the turn by its id: %d %s", code, body)
	}
	if code, body := call(http.MethodGet, "/v2/read?target="+sidA+"&turn="+turn.Turn+"&last=1", ""); code != http.StatusBadRequest {
		t.Fatalf("a turn and the last reply: %d %s", code, body)
	}

	// A request: what it asks, then the answer.
	h.tmux("send-keys", "-t", pane, "block", "Enter")
	var req string
	h.eventually("a request", func() bool {
		s, ok := h.sessionOf(sidA)
		if ok && len(s.Requests) == 1 {
			req = s.Requests[0].ID
		}
		return req != ""
	})
	h.eventually("what the request asks", func() bool {
		code, body := call(http.MethodGet, "/v2/request?target="+sidA+"&request="+req, "")
		return code == http.StatusOK && strings.Contains(body, `"command":"date"`)
	})
	if code, body := call(http.MethodPost, "/v2/act", `{"verb":"answer","target":"`+sidA+`","request":"`+req+`","decision":"allow"}`); code != http.StatusOK {
		t.Fatalf("answer: %d %s", code, body)
	}
	h.eventually("the agent receives the answer", func() bool {
		got, _ := os.ReadFile(out)
		return strings.Contains(string(got), "hook:allow")
	})
	if code, body := call(http.MethodPost, "/v2/act", `{"verb":"answer","target":"`+sidA+`","request":"`+req+`","decision":"allow"}`); code != http.StatusConflict || !strings.Contains(body, "refused:changed") {
		t.Fatalf("answering twice: %d %s", code, body)
	}

	// A start opens the template's agent beside serve's window, on the
	// owner's credential, and prompts it as the person would.
	h.tmux("set-option", "-g", "@tmag-start-helper", filepath.Join(bin, "claude"))
	startable(h, map[string]string{"FAKE_SESSION": sidB, "FAKE_HOOKS": "1", "FAKE_TURN_MS": "500", "FAKE_OUT": filepath.Join(h.dir, "b")})
	if code, body := call(http.MethodPost, "/v2/act", `{"verb":"start","template":"helper","dir":"`+h.dir+`","text":"started from the phone"}`); code != http.StatusOK ||
		!strings.Contains(body, sidB) || !strings.Contains(body, `"via":"pane"`) {
		t.Fatalf("start: %d %s", code, body)
	}
	lastReply(t, h, sidB, "started from the phone")
	if ev := startEvent(t, h, sidB); ev.Credential != issued.ID || ev.By != nil || ev.Template != "helper" {
		t.Fatalf("Start event = %+v", ev)
	}
	if code, body := call(http.MethodPost, "/v2/act", `{"verb":"start","agent":"claude","dir":"relative"}`); code != http.StatusBadRequest {
		t.Fatalf("a start without an absolute dir: %d %s", code, body)
	}

	// The page reads a screen, at its pane's size, and types into the pane
	// that shows it.
	var screen struct {
		Screen        string `json:"screen"`
		Width, Height int
	}
	if code, body := call(http.MethodGet, "/v2/read?target="+sidA+"&lines=20", ""); code != http.StatusOK || json.Unmarshal([]byte(body), &screen) != nil ||
		screen.Screen == "" || screen.Width < 1 || screen.Height < 1 {
		t.Fatalf("read lines: %d %s", code, body)
	}
	var info struct{ Keys []string }
	if code, body := call(http.MethodGet, "/v2/info", ""); code != http.StatusOK || json.Unmarshal([]byte(body), &info) != nil || !slices.Equal(info.Keys, query.KeyNames) {
		t.Fatalf("info names the keys %q", info.Keys)
	}
	// The receipt reads the screen the keys made, which the next keys types on.
	var typed struct{ Read struct{ Text, Screen string } }
	if code, body := call(http.MethodPost, "/v2/act", `{"verb":"keys","target":"`+sidA+`","screen":"`+screen.Screen+`","keys":["-",";"]}`); code != http.StatusOK ||
		json.Unmarshal([]byte(body), &typed) != nil || !strings.Contains(typed.Read.Text, "-;") || typed.Read.Screen == screen.Screen {
		t.Fatalf("keys: %d %s", code, body)
	}
	if code, body := call(http.MethodPost, "/v2/act", `{"verb":"keys","target":"`+sidA+`","screen":"`+typed.Read.Screen+`","keys":["BSpace","BSpace"]}`); code != http.StatusOK {
		t.Fatalf("keys on the screen the last keys made: %d %s", code, body)
	}
	if i := slices.IndexFunc(h.events(sidA), func(e eventlog.Event) bool { return e.Event == eventlog.Keys }); i < 0 || h.events(sidA)[i].Credential != issued.ID {
		t.Fatalf("no Keys event on the credential: %+v", h.events(sidA))
	}

	// The client pairs another device on its own account.
	code, body := call(http.MethodPost, "/v2/credentials/pair", `{"label":"tablet"}`)
	var invited struct{ Pairing auth.Invitation }
	if code != http.StatusOK || json.Unmarshal([]byte(body), &invited) != nil {
		t.Fatalf("pair a device: %d %s", code, body)
	}
	res, err = client.Post(base+"/v2/pair", "application/json", strings.NewReader(`{"code":"`+invited.Pairing.Code+`"}`))
	if err != nil {
		t.Fatal(err)
	}
	var tablet struct{ Credential auth.Issued }
	err = json.NewDecoder(res.Body).Decode(&tablet)
	res.Body.Close()
	if err != nil || tablet.Credential.PairedBy != issued.ID {
		t.Fatalf("redeem: %d, credential %s paired by %q, %v", res.StatusCode, tablet.Credential.ID, tablet.Credential.PairedBy, err)
	}
	if r := h.tmag("", "auth", "list"); r.code != 0 || !strings.Contains(r.out, "\tpaired by "+issued.ID+"\n") {
		t.Fatalf("auth list: %d %s", r.code, r.out)
	}

	// A separate CLI process revokes admission, with what the credential
	// paired. Existing gates still refused the stale request above;
	// authority does not bypass session state checks.
	if r := h.tmag("", "auth", "revoke", issued.ID); r.code != 0 || !strings.Contains(r.out, "Also revoked what it paired: "+tablet.Credential.ID) {
		t.Fatalf("revoke: %d %s", r.code, r.out)
	}
	if code, _ := call(http.MethodGet, "/v2/list", ""); code != http.StatusUnauthorized {
		t.Fatalf("revoked client: %d", code)
	}
	token = tablet.Credential.Token
	if code, _ := call(http.MethodGet, "/v2/list", ""); code != http.StatusUnauthorized {
		t.Fatalf("the device it paired: %d", code)
	}
	// Closing the window stops it, and the page's address goes with it.
	h.tmux("kill-window", "-t", window)
	h.eventually("the page's address gone from tmux", func() bool {
		return h.tmux("show-option", "-gqv", "@tmag_api_addr") == ""
	})
}

// A start through serve waits twenty seconds for its agent to show its
// session, not the two minutes a person's start waits, which still waits
// when serve's, begun after it, has given up: past them it fails as one of
// the person's does, with the pane, whose window stays and whose screen the
// client reads, for the person to answer what holds the agent. The twenty
// seconds bound only that wait: Codex, which takes its task once the turn
// of tmag's first prompt has ended, takes it past them.
func TestAServedStartWaitsTwentySecondsForItsSession(t *testing.T) {
	h := start(t)
	mute, codex := filepath.Join(h.dir, "c"), filepath.Join(h.dir, "d")
	// Without its hooks, this agent never shows a session.
	startable(h, map[string]string{"FAKE_SESSION": sidC, "FAKE_OUT": mute})
	agents := func() int {
		return strings.Count(h.tmux("list-panes", "-a", "-F", "#{pane_current_command}"), "claude")
	}
	waiting := person(h, `"$TMAG_BIN" start claude >"$OUT" 2>&1`)
	h.eventually("the window of the person's start", func() bool { return agents() == 1 })
	call := serving(h)
	type answer struct {
		code int
		body string
		took time.Duration
	}
	stuck := make(chan answer, 1)
	go func() {
		began := time.Now()
		code, body := call(http.MethodPost, "/v2/act", `{"verb":"start","agent":"claude","dir":"`+h.dir+`","text":"never given"}`)
		stuck <- answer{code, body, time.Since(began)}
	}()
	// A window takes the environment set when it opens: Codex's, the next.
	h.eventually("the window of the agent serve started", func() bool { return agents() == 2 })
	startable(h, map[string]string{"FAKE_SESSION": sidD, "FAKE_HOOKS": "1", "FAKE_TURN_MS": "21000", "FAKE_OUT": codex})
	began := time.Now()
	code, body := call(http.MethodPost, "/v2/act", `{"verb":"start","agent":"codex","dir":"`+h.dir+`","text":"the task"}`)
	if took := time.Since(began); code != http.StatusOK || !strings.Contains(body, `"id":"`+sidD+`"`) || !strings.Contains(body, `"via":"pane"`) || took < 21*time.Second {
		t.Fatalf("a start whose first turn outlasts twenty seconds: %d after %s, %s", code, took, body)
	}
	readEventually(t, codex, "tmag started you in this tmux window.", "the task")

	var a answer
	select {
	case a = <-stuck:
	case <-time.After(time.Minute):
		t.Fatal("the start whose agent shows no session did not answer")
	}
	var doc struct {
		Pane eventlog.PaneRef `json:"pane"`
	}
	if a.code != http.StatusGatewayTimeout || json.Unmarshal([]byte(a.body), &doc) != nil || doc.Pane.ID == "" ||
		!strings.Contains(a.body, `"code":"timeout","message":"the agent started in `+doc.Pane.ID+`, which shows no session tmag can prove yet`) {
		t.Fatalf("a start whose agent shows no session: %d %s", a.code, a.body)
	}
	if a.took < 20*time.Second || a.took > time.Minute {
		t.Fatalf("the start whose agent shows no session answered after %s", a.took)
	}
	if !strings.Contains(h.tmux("list-panes", "-a", "-F", "#{pane_id} #{pane_current_command}"), doc.Pane.ID+" claude") {
		t.Fatalf("the agent's window is gone: %s", h.tmux("list-panes", "-a", "-F", "#{pane_id} #{pane_current_command}"))
	}
	if code, body := call(http.MethodGet, "/v2/read?target="+url.QueryEscape(doc.Pane.ID)+"&lines=20", ""); code != http.StatusOK || !strings.Contains(body, "ready") {
		t.Fatalf("the pane's screen: %d %s", code, body)
	}
	if b, _ := os.ReadFile(mute); strings.Contains(string(b), "never given") {
		t.Fatalf("an agent that showed no session was given its prompt: %s", b)
	}
	if b, _ := os.ReadFile(waiting); len(b) != 0 {
		t.Fatalf("the person's start, begun before serve's, ended within twenty seconds: %s", b)
	}
}

func TestAgentCannotIssueOwnerCredentials(t *testing.T) {
	h := start(t)
	d := h.daemon()
	d.hook(map[string]any{"hook_event_name": "SessionStart", "session_id": sidC, "source": "startup"})
	h.waitSession(sidC, "idle")
	for _, verb := range []string{"issue", "pair"} {
		r := d.tool(sidC, "auth", verb, "agent-escape", "--json")
		if r.code != 3 || !strings.Contains(r.out, "refused:agent") {
			t.Fatalf("agent credential mutation %s: %d", verb, r.code)
		}
	}
	if r := h.tmag("", "auth", "issue", "person", "--json"); r.code != 0 {
		t.Fatalf("person issuance: %d", r.code)
	}
}

// The key binding's --open path must diagnose an occupied port before opening
// a window, and must not mistake a redirect to tmag for tmag at that address.
func TestServeOpenPreflightsAddress(t *testing.T) {
	h := start(t)
	tmag := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Tmag-API-Schema", "tmag/http/v2")
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer tmag.Close()
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	defer other.Close()
	redirect := httptest.NewServer(http.RedirectHandler(tmag.URL+"/v2/info", http.StatusFound))
	defer redirect.Close()
	before := h.tmux("list-windows", "-a", "-F", "#{window_id}")
	for _, c := range []struct{ addr, message string }{
		{tmag.Listener.Addr().String(), "tmag serve already runs at http://" + tmag.Listener.Addr().String()},
		{other.Listener.Addr().String(), "another program listens on " + other.Listener.Addr().String()},
		{redirect.Listener.Addr().String(), "another program listens on " + redirect.Listener.Addr().String()},
		{"0.0.0.0:0", "serve listens on loopback only"},
		{"[fe80::1%lo]:0", "serve listens on loopback only"},
	} {
		t.Run(c.addr, func(t *testing.T) {
			h.tmux("set-option", "-g", "@tmag-serve", "--addr "+c.addr)
			r := h.tmag("", "serve", "--open", "--server", h.name)
			if r.code != 1 || !strings.Contains(r.out, c.message) || !strings.Contains(r.out, "next:") {
				t.Fatalf("serve --open: exit %d, %s; want exit 1, %q and next:", r.code, r.out, c.message)
			}
			if after := h.tmux("list-windows", "-a", "-F", "#{window_id}"); after != before {
				t.Fatalf("preflight created windows: before %q, after %q", before, after)
			}
		})
	}
}

// streamFollower follows serve's /v2/watch as a client does, with the
// follower's rules, and checks each event as it comes: it follows the
// snapshot or event before it, or the cursor the stream resumed after, by
// one, so that none is missed and none comes twice.
type streamFollower struct {
	*follower
	h     *harness
	base  string
	token string
	stop  context.CancelFunc
	ended chan struct{} // closed when the stream ends

	mu       sync.Mutex
	gap      string // the first event out of its place
	snapshot string // the first snapshot, as sent
}

// followServe follows serve's watch on token, after the cursor since
// unless it is empty.
func (h *harness) followServe(base, token, since string) *streamFollower {
	h.t.Helper()
	f := &streamFollower{follower: &follower{t: h.t, lines: make(chan []byte, 1024), sessions: map[string]query.Session{}}, h: h, base: base, token: token}
	f.open(since)
	return f
}

// open subscribes, after the cursor since unless it is empty, as a client
// reconnects with Last-Event-ID.
func (f *streamFollower) open(since string) {
	f.h.t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	f.h.t.Cleanup(cancel)
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, f.base+"/v2/watch", nil)
	req.Header.Set("Authorization", "Bearer "+f.token)
	last := int64(-1)
	if since != "" {
		req.Header.Set("Last-Event-ID", since)
		last, _ = strconv.ParseInt(since, 10, 64)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		f.h.t.Fatal(err)
	}
	if res.StatusCode != http.StatusOK {
		f.h.t.Fatalf("watch: %d", res.StatusCode)
	}
	ended := make(chan struct{})
	f.stop, f.ended = cancel, ended
	go func() {
		defer close(ended)
		defer res.Body.Close()
		sc := bufio.NewScanner(res.Body)
		sc.Buffer(make([]byte, 64<<10), 16<<20)
		event, data := "", ""
		for sc.Scan() {
			line := sc.Text()
			if line != "" {
				if v, ok := strings.CutPrefix(line, "event: "); ok {
					event = v
				} else if v, ok := strings.CutPrefix(line, "data: "); ok {
					data = v
				}
				continue
			}
			if event == "doc" {
				f.check(&last, data)
				f.lines <- []byte(data)
			}
			event, data = "", ""
		}
	}()
}

func (f *streamFollower) check(last *int64, data string) {
	var d struct {
		Type  string
		Seq   int64
		Event struct{ Seq int64 }
	}
	_ = json.Unmarshal([]byte(data), &d)
	f.mu.Lock()
	defer f.mu.Unlock()
	switch d.Type {
	case "snapshot":
		*last = d.Seq
		if f.snapshot == "" {
			f.snapshot = data
		}
	case "event":
		if *last >= 0 && d.Event.Seq != *last+1 && f.gap == "" {
			f.gap = fmt.Sprintf("event %d after %d", d.Event.Seq, *last)
		}
		*last = d.Event.Seq
	}
}

// leave ends the stream, as a client that disconnects, once it applied
// every document the stream sent.
func (f *streamFollower) leave() {
	f.h.t.Helper()
	f.stop()
	f.waitEnd()
	for {
		select {
		case line := <-f.lines:
			f.apply(line)
		default:
			return
		}
	}
}

func (f *streamFollower) waitEnd() {
	f.h.t.Helper()
	select {
	case <-f.ended:
	case <-time.After(5 * time.Second):
		f.h.t.Fatal("the stream did not end")
	}
}

// intact fails the test if an event came out of its place.
func (f *streamFollower) intact() {
	f.h.t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.gap != "" {
		f.h.t.Fatalf("the stream sent %s", f.gap)
	}
}

// Clients that watch serve at once each rebuild every session and pane as
// list --json reports them, from one stream without a gap or an event twice:
// one that joins the watch another started from a snapshot as the watch
// would have sent it, one that comes back after an event from the events
// serve kept, and one whose cursor serve did not keep from a snapshot. A
// revoked credential ends its own stream only.
func TestServeSharesItsWatch(t *testing.T) {
	h := start(t)
	pane := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA, "FAKE_HOOKS": "1"}, filepath.Join(bin, "claude"))
	// A name of its own turns tmux's automatic-rename off, which would
	// otherwise rename the window between the two snapshots compared below.
	h.tmux("rename-window", "-t", pane, "work")
	h.waitPane(pane, "idle", "process")
	// A turn of a session no pane shows, as a daemon's hooks report it.
	turn := func(prompt string) {
		h.externalHook(map[string]any{"hook_event_name": "UserPromptSubmit", "session_id": sidB, "cwd": h.dir, "prompt_id": prompt})
		h.externalHook(map[string]any{"hook_event_name": "Stop", "session_id": sidB, "cwd": h.dir})
	}
	turn("p1")
	base := served(h)
	store := auth.Store{Dir: os.Getenv("TMAG_AUTH_DIR")}
	var issued [3]auth.Issued
	for i := range issued {
		var err error
		if issued[i], err = store.Issue(context.Background(), fmt.Sprint("device ", i), 0); err != nil {
			t.Fatal(err)
		}
	}

	one := h.followServe(base, issued[0].Token, "")
	one.agrees(h)
	two := h.followServe(base, issued[1].Token, "")
	two.agrees(h)
	if one.snapshots != 1 || two.snapshots != 1 {
		t.Fatalf("snapshots: %d and %d", one.snapshots, two.snapshots)
	}
	// Nothing happened between them: the snapshot is the watch's, byte for
	// byte.
	if two.snapshot != one.snapshot {
		t.Fatalf("the snapshot of a client that joined the watch differs from the watch's own:\n%s\n%s", two.snapshot, one.snapshot)
	}
	turn("p2")
	one.agrees(h)
	two.agrees(h)

	one.leave()
	turn("p3")
	two.agrees(h)
	one.open(fmt.Sprint(one.seq))
	one.agrees(h)
	if one.snapshots != 1 {
		t.Fatal("a client that came back took a snapshot, where serve kept the events it missed")
	}

	three := h.followServe(base, issued[2].Token, "1")
	three.agrees(h)
	if three.snapshots != 1 {
		t.Fatalf("a client whose cursor serve did not keep took %d snapshots", three.snapshots)
	}

	if r := h.tmag("", "auth", "revoke", issued[1].ID); r.code != 0 {
		t.Fatalf("revoke: %d %s", r.code, r.out)
	}
	two.waitEnd()
	turn("p4")
	one.agrees(h)
	three.agrees(h)
	for _, f := range []*streamFollower{one, two, three} {
		f.intact()
	}
}
