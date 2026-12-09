package serve

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/auth"
	"github.com/ChrAlpha/tmux-agent-experience/internal/query"
)

func fixture(t *testing.T, run Runner) (*Server, auth.Store, auth.Issued) {
	t.Helper()
	store := auth.Store{Dir: t.TempDir()}
	c, err := store.Issue(context.Background(), "test client", 0)
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(Config{Auth: store, Run: run, Hosts: []string{"box.example"}, Origins: []string{"https://client.example"}})
	if err != nil {
		t.Fatal(err)
	}
	return s, store, c
}
func call(s *Server, method, path, body, token, host, origin string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "http://localhost"+path, strings.NewReader(body))
	if host != "" {
		r.Host = host
	}
	r.Header.Set("Authorization", "Bearer "+token)
	if origin != "" {
		r.Header.Set("Origin", origin)
	}
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	return w
}
func TestAdmissionAndIndependentContract(t *testing.T) {
	calls := 0
	s, _, c := fixture(t, func(ctx context.Context, args []string, in io.Reader, out, stderr io.Writer) int {
		calls++
		if query.OwnerGrant(ctx).ID() == "" {
			t.Error("owner grant lost")
		}
		_, _ = io.WriteString(out, `{"schema":"tmag/v2","sessions":[]}`)
		return 0
	})
	for _, v := range []struct {
		token, host, origin string
		status              int
	}{
		{"", "localhost", "", 401}, {c.Token, "evil.example", "", 403}, {c.Token, "localhost", "https://evil.example", 403},
		{c.Token, "localhost", "https://localhost", 403},
		{c.Token, "box.example", "https://client.example", 200}, {c.Token, "localhost", "", 200},
	} {
		res := call(s, "GET", "/v2/list", "", v.token, v.host, v.origin)
		if res.Code != v.status {
			t.Errorf("admission = %d, want %d", res.Code, v.status)
		}
	}
	if calls != 2 {
		t.Fatalf("unauthorized request reached the runner (%d)", calls)
	}
	info := call(s, "GET", "/v2/info", "", c.Token, "", "")
	if !strings.Contains(info.Body.String(), Schema) || !strings.Contains(info.Body.String(), "instance") {
		t.Fatal("missing public contract discovery")
	}
	if !strings.Contains(info.Body.String(), `"send"`) {
		t.Fatal("send is not among the operations")
	}
	for _, path := range []string{"/app.js", "/", "/api/machines"} {
		if got := call(s, "GET", path, "", c.Token, "", ""); got.Code != 404 {
			t.Errorf("client route %s is still served", path)
		}
	}
	preflight := call(s, "OPTIONS", "/v2/act", "", "", "box.example", "https://client.example")
	if preflight.Code != 204 || preflight.Header().Get("Access-Control-Allow-Origin") != "https://client.example" {
		t.Fatal("explicit client origin cannot preflight")
	}
}

// A page's files are served beside the API to whoever the Host and Origin
// checks admit, as they are when asked, and nothing outside their directory.
func TestPageIsItsFiles(t *testing.T) {
	base := t.TempDir()
	dir := filepath.Join(base, "web")
	write := func(name, data string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("index.html", "<!doctype html>one")
	write("assets/app.js", "export {}")
	write(".env", "TOKEN=secret")
	write(".git/config", "[core]")
	if err := os.WriteFile(filepath.Join(base, "secret"), []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(base, "secret"), filepath.Join(dir, "out")); err != nil {
		t.Fatal(err)
	}
	store := auth.Store{Dir: t.TempDir()}
	run := func(ctx context.Context, args []string, in io.Reader, out, stderr io.Writer) int { return 0 }
	for _, bad := range []string{"web", filepath.Join(base, "none"), base} {
		if _, err := New(Config{Auth: store, Run: run, Page: bad}); err == nil {
			t.Errorf("a page in %s was taken", bad)
		}
	}
	s, err := New(Config{Auth: store, Run: run, Hosts: []string{"box.example"}, Page: dir})
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range []struct {
		method, path, host string
		status             int
		body, typ          string
	}{
		{"GET", "/", "", 200, "<!doctype html>one", "text/html"},
		{"GET", "/assets/app.js", "box.example", 200, "export {}", "javascript"},
		{"HEAD", "/assets/app.js", "", 200, "", "javascript"},
		{"GET", "/assets/../index.html", "", 200, "<!doctype html>one", "text/html"},
		{"GET", "/assets", "", 404, "", ""},
		{"GET", "/missing.js", "", 404, "", ""},
		{"GET", "/out", "", 404, "", ""},
		{"GET", "/../secret", "", 404, "", ""},
		{"GET", "/.env", "", 404, "", ""},
		{"GET", "/.git/config", "", 404, "", ""},
		{"GET", "/assets/../.env", "", 404, "", ""},
		{"POST", "/", "", 405, "", ""},
		{"GET", "/", "evil.example", 403, "", ""},
		{"GET", "/v2/list", "", 401, "", ""},
		{"GET", "/v2", "", 401, "", ""},
	} {
		res := call(s, v.method, v.path, "", "", v.host, "")
		if res.Code != v.status || v.body != "" && res.Body.String() != v.body || !strings.Contains(res.Header().Get("Content-Type"), v.typ) {
			t.Errorf("%s %s on %q = %d %q %q", v.method, v.path, v.host, res.Code, res.Body.String(), res.Header().Get("Content-Type"))
		}
		if res.Code == 200 && res.Header().Get("Cache-Control") != "no-cache" {
			t.Errorf("%s %s caches as %q", v.method, v.path, res.Header().Get("Cache-Control"))
		}
	}
	// A page unpacked again into a new directory of the same name is the
	// page from then on.
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	write("index.html", "<!doctype html>two")
	if res := call(s, "GET", "/", "", "", "", ""); res.Code != 200 || res.Body.String() != "<!doctype html>two" {
		t.Errorf("the updated page = %d %q", res.Code, res.Body.String())
	}
}
func TestActionsPreserveArgumentsAndGates(t *testing.T) {
	var got []string
	var text string
	s, _, c := fixture(t, func(ctx context.Context, args []string, in io.Reader, out, stderr io.Writer) int {
		got = args
		if in != nil {
			b, _ := io.ReadAll(in)
			text = string(b)
		}
		_, _ = io.WriteString(out, `{"schema":"tmag/v2","error":{"code":"refused:changed","message":"changed"}}`)
		return 3
	})
	r := call(s, "POST", "/v2/act", `{"verb":"send","target":"--json","text":"hello"}`, c.Token, "", "")
	if r.Code != 409 || strings.Join(got, " ") != "send --json -- --json -" || text != "hello" {
		t.Fatal("control arguments or refusal changed")
	}
	r = call(s, "POST", "/v2/act", `{"verb":"shell","target":"--json","text":"hello"}`, c.Token, "", "")
	if r.Code != 400 {
		t.Fatalf("an unknown control verb: %d", r.Code)
	}
	got = nil
	for _, b := range []string{`{"verb":"shell","target":"a"}`, `{"verb":"send","target":"a","machine":"remote"}`, `{"verb":"send","target":"a"} {}`} {
		if res := call(s, "POST", "/v2/act", b, c.Token, "", ""); res.Code != 400 {
			t.Error("non-contract action accepted")
		}
	}
	if got != nil {
		t.Fatal("invalid action reached local CLI")
	}
}

// A read names one of what it reads, within its bounds, and the target stays
// literal.
func TestReadTakesOneOfLastLinesOrTurns(t *testing.T) {
	var got []string
	s, _, c := fixture(t, func(ctx context.Context, args []string, in io.Reader, out, stderr io.Writer) int {
		got = args
		_, _ = io.WriteString(out, `{"schema":"tmag/v2"}`)
		return 0
	})
	for query, want := range map[string]string{
		"last=1":               "read --json --last -- --x",
		"lines=40":             "read --json --lines 40 -- --x",
		"turns=20":             "read --json --turns 20 -- --x",
		"turns=07":             "read --json --turns 7 -- --x",
		"turns=20&before=--t1": "read --json --turns 20 --before=--t1 -- --x",
	} {
		got = nil
		if r := call(s, "GET", "/v2/read?target=--x&"+query, "", c.Token, "", ""); r.Code != 200 || strings.Join(got, " ") != want {
			t.Errorf("%s: %d %q", query, r.Code, got)
		}
	}
	for _, query := range []string{"", "last=1&turns=2", "lines=5&turns=2", "turns=0", "turns=21", "turns=x", "lines=2001",
		"before=t1", "last=1&before=t1", "lines=5&before=t1", "turn=t2&before=t1"} {
		got = nil
		if r := call(s, "GET", "/v2/read?target=a&"+query, "", c.Token, "", ""); r.Code != 400 || got != nil {
			t.Errorf("%q: %d, ran %q", query, r.Code, got)
		}
	}
}

// info says whether serve's tmux server tells the person of alerts away from
// the terminal, as hooks decide it, from one read of its options per request,
// and never what its command runs; when it cannot read them, it says nothing
// of alerts, rather than that they are off.
func TestInfoSaysWhetherAlertsReachThePerson(t *testing.T) {
	run := func(context.Context, []string, io.Reader, io.Writer, io.Writer) int { return 0 }
	bare, store, c := fixture(t, run)
	if info := call(bare, "GET", "/v2/info", "", c.Token, "", ""); info.Code != 200 || strings.Contains(info.Body.String(), `"notify"`) {
		t.Fatalf("info of a serve that reads no tmux server: %d %s", info.Code, info.Body)
	}

	var values map[string]string
	var readErr error
	reads := 0
	s, err := New(Config{Auth: store, Run: run, TmuxOptions: func(_ context.Context, names ...string) (map[string]string, error) {
		reads++
		if !slices.Equal(names, []string{"@tmag-notify", "@tmag-alert"}) {
			t.Errorf("info read the options %v", names)
		}
		return values, readErr
	}})
	if err != nil {
		t.Fatal(err)
	}
	const command = `curl -d "$TMAG_MESSAGE" ntfy.sh/a-secret-topic`
	off, on := "false", "true"
	for i, v := range []struct {
		values map[string]string
		err    error
		want   string // "" for no notify
	}{
		{map[string]string{"@tmag-alert": "blocked,finished"}, nil, off},
		{map[string]string{"@tmag-notify": command, "@tmag-alert": "blocked,finished"}, nil, on},
		{map[string]string{"@tmag-notify": command, "@tmag-alert": "blocked"}, nil, on},
		{map[string]string{"@tmag-notify": command, "@tmag-alert": " finished"}, nil, on},
		{map[string]string{"@tmag-notify": command, "@tmag-alert": "off"}, nil, off},
		// Without the tmux plugin, which sets @tmag-alert, hooks run the
		// command for no alert.
		{map[string]string{"@tmag-notify": command}, nil, off},
		{nil, context.DeadlineExceeded, ""},
	} {
		values, readErr = v.values, v.err
		res := call(s, "GET", "/v2/info", "", c.Token, "", "")
		var doc map[string]json.RawMessage
		if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &doc) != nil || string(doc["notify"]) != v.want {
			t.Errorf("%v, %v: %d %s", v.values, v.err, res.Code, res.Body)
		}
		if strings.Contains(res.Body.String(), "secret-topic") {
			t.Errorf("info shows the command: %s", res.Body)
		}
		if reads != i+1 {
			t.Fatalf("%d requests read the options %d times", i+1, reads)
		}
	}
}

func TestPairingIssuesIndependentCredentials(t *testing.T) {
	s, store, c := fixture(t, func(context.Context, []string, io.Reader, io.Writer, io.Writer) int { return 0 })
	p, err := store.Pair(context.Background(), "phone", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(map[string]string{"code": p.Code})
	res := call(s, "POST", "/v2/pair", string(b), "", "box.example", "")
	var d struct{ Credential auth.Issued }
	if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &d) != nil || d.Credential.ID == c.ID {
		t.Fatal("pairing did not issue its own credential")
	}
	if _, err = store.Authenticate(context.Background(), d.Credential.Token); err != nil {
		t.Fatal(err)
	}
	if res = call(s, "POST", "/v2/pair", string(b), "", "box.example", ""); res.Code != 403 {
		t.Fatal("pairing code reused")
	}
}

// A device manages the credentials as the terminal does: it lists them,
// pairs another device on its own account, and revokes one, itself and
// what it paired included; a revoked one does none of it.
func TestCredentialsAreManagedFromADevice(t *testing.T) {
	s, store, c := fixture(t, func(context.Context, []string, io.Reader, io.Writer, io.Writer) int { return 0 })
	var list struct {
		Schema      string
		Instance    string
		Credentials []auth.Credential
	}
	res := call(s, "GET", "/v2/credentials", "", c.Token, "", "")
	if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &list) != nil || list.Schema != Schema || list.Instance == "" ||
		len(list.Credentials) != 1 || list.Credentials[0].ID != c.ID || strings.Contains(res.Body.String(), c.Token) {
		t.Fatalf("list: %d %s", res.Code, res.Body)
	}
	if res = call(s, "POST", "/v2/credentials/pair", `{"label":""}`, c.Token, "", ""); res.Code != 400 {
		t.Fatalf("an empty label: %d", res.Code)
	}
	res = call(s, "POST", "/v2/credentials/pair", `{"label":"tablet"}`, c.Token, "", "")
	var invited struct{ Pairing auth.Invitation }
	if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &invited) != nil || invited.Pairing.Code == "" {
		t.Fatalf("pair: %d %s", res.Code, res.Body)
	}
	b, _ := json.Marshal(map[string]string{"code": invited.Pairing.Code})
	var redeemed struct{ Credential auth.Issued }
	if res = call(s, "POST", "/v2/pair", string(b), "", "", ""); res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &redeemed) != nil ||
		redeemed.Credential.Label != "tablet" || redeemed.Credential.PairedBy != c.ID {
		t.Fatalf("redeem: %d %s", res.Code, res.Body)
	}
	if res = call(s, "POST", "/v2/credentials/revoke", `{"credential":"0123456789abcdef"}`, c.Token, "", ""); res.Code != 404 {
		t.Fatalf("revoke of none: %d", res.Code)
	}
	if res = call(s, "POST", "/v2/credentials/revoke", `{}`, c.Token, "", ""); res.Code != 400 {
		t.Fatalf("revoke naming none: %d", res.Code)
	}
	other, err := store.Issue(context.Background(), "script", 0)
	if err != nil {
		t.Fatal(err)
	}
	if res = call(s, "POST", "/v2/credentials/revoke", `{"credential":"`+other.ID+`"}`, c.Token, "", ""); res.Code != 200 || !strings.Contains(res.Body.String(), `"paired":[]`) {
		t.Fatalf("revoke one that paired none: %d %s", res.Code, res.Body)
	}
	var revoked struct {
		Revoked string
		Paired  []string
	}
	if res = call(s, "POST", "/v2/credentials/revoke", `{"credential":"`+c.ID+`"}`, c.Token, "", ""); res.Code != 200 ||
		json.Unmarshal(res.Body.Bytes(), &revoked) != nil || revoked.Revoked != c.ID || !slices.Equal(revoked.Paired, []string{redeemed.Credential.ID}) {
		t.Fatalf("revoke itself: %d %s", res.Code, res.Body)
	}
	for _, token := range []string{c.Token, redeemed.Credential.Token} {
		if res = call(s, "GET", "/v2/credentials", "", token, "", ""); res.Code != 401 {
			t.Fatalf("a revoked credential listed: %d", res.Code)
		}
	}
}
func TestRevocationClosesAnExistingSubscription(t *testing.T) {
	stopped := make(chan struct{})
	s, store, c := fixture(t, func(ctx context.Context, args []string, in io.Reader, out, stderr io.Writer) int {
		defer close(stopped)
		if strings.Join(args, " ") != "watch --since 17" {
			t.Error("cursor not relayed")
		}
		_, _ = io.WriteString(out, "{\"schema\":\"tmag/v2\",\"type\":\"snapshot\",\"seq\":18}\n")
		<-ctx.Done()
		return 0
	})
	hs := httptest.NewServer(s)
	defer hs.Close()
	req, _ := http.NewRequest(http.MethodGet, hs.URL+"/v2/watch?since=17", nil)
	req.Header.Set("Authorization", "Bearer "+c.Token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	done := make(chan string, 1)
	go func() { b, _ := io.ReadAll(res.Body); done <- string(b) }()
	if _, err = store.Revoke(context.Background(), c.ID, false); err != nil {
		t.Fatal(err)
	}
	select {
	case data := <-done:
		if !strings.Contains(data, "id: 18") {
			t.Fatal("missing cursor frame")
		}
	case <-time.After(4 * time.Second):
		t.Fatal("revoked watch stayed open")
	}
	select {
	case <-stopped:
	case <-time.After(time.Second):
		t.Fatal("local watch outlived subscription")
	}
}

// A watch relays each document of the local watch as one SSE frame, with
// the snapshot's or event's sequence number as its id, so that a client
// reconnects with Last-Event-ID; a replacement snapshot is one more frame.
func TestWatchRelaysSnapshotsAndEventsWithNumericIDs(t *testing.T) {
	s, _, c := fixture(t, func(ctx context.Context, args []string, in io.Reader, out, stderr io.Writer) int {
		if strings.Join(args, " ") != "watch --since 17" {
			t.Errorf("runner args = %q", args)
		}
		_, _ = io.WriteString(out, "{\"schema\":\"tmag/v2\",\"type\":\"event\",\"event\":{\"seq\":18}}\n")
		_, _ = io.WriteString(out, "{\"schema\":\"tmag/v2\",\"type\":\"snapshot\",\"seq\":29,\"sessions\":[],\"panes\":[]}\n")
		return 0
	})
	res := call(s, "GET", "/v2/watch?since=17", "", c.Token, "box.example", "")
	data := res.Body.String()
	if res.Code != 200 || !strings.Contains(data, "id: 18\nevent: doc") || !strings.Contains(data, "id: 29\nevent: doc") || strings.Count(data, "id:") != 2 {
		t.Fatalf("watch frames: %d %s", res.Code, data)
	}
}
func TestAcceptedActionOutlivesDisconnect(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	finished := make(chan struct{})
	s, _, c := fixture(t, func(ctx context.Context, args []string, in io.Reader, out, stderr io.Writer) int {
		close(started)
		<-release
		if ctx.Err() != nil {
			t.Error("accepted action canceled by disconnect")
		}
		_, _ = io.WriteString(out, `{"schema":"tmag/v2"}`)
		close(finished)
		return 0
	})
	hs := httptest.NewServer(s)
	defer hs.Close()
	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, hs.URL+"/v2/act", strings.NewReader(`{"verb":"interrupt","target":"session"}`))
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Content-Type", "application/json")
	go func() {
		res, err := http.DefaultClient.Do(req)
		if err == nil {
			res.Body.Close()
		}
	}()
	<-started
	cancel()
	close(release)
	select {
	case <-finished:
	case <-time.After(time.Second):
		t.Fatal("action did not finish")
	}
}

type stalledBody struct {
	io.Reader
	started chan struct{}
	release chan struct{}
	first   bool
}

func (b *stalledBody) Read(p []byte) (int, error) {
	if !b.first {
		b.first = true
		close(b.started)
		<-b.release
	}
	return b.Reader.Read(p)
}
func (*stalledBody) Close() error { return nil }
func TestRevocationBeforeBodyCompletionPreventsAdmission(t *testing.T) {
	ran := false
	s, store, c := fixture(t, func(context.Context, []string, io.Reader, io.Writer, io.Writer) int { ran = true; return 0 })
	body := &stalledBody{Reader: strings.NewReader(`{"verb":"interrupt","target":"session"}`), started: make(chan struct{}), release: make(chan struct{})}
	r := httptest.NewRequest(http.MethodPost, "http://localhost/v2/act", body)
	r.Header.Set("Authorization", "Bearer "+c.Token)
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() { defer close(done); s.ServeHTTP(w, r) }()
	<-body.started
	if _, err := store.Revoke(context.Background(), c.ID, false); err != nil {
		t.Fatal(err)
	}
	close(body.release)
	<-done
	if ran || w.Code != http.StatusUnauthorized {
		t.Fatalf("revoked upload executed: %v, status %d", ran, w.Code)
	}
}

// A start names an agent or a template, and an absolute directory, and may
// open the agent's resume picker: never a command, and the name stays
// literal.
func TestStartNamesAnAgentOrATemplate(t *testing.T) {
	var got []string
	var text string
	s, _, c := fixture(t, func(ctx context.Context, args []string, in io.Reader, out, stderr io.Writer) int {
		got, text = args, ""
		if in != nil {
			b, _ := io.ReadAll(in)
			text = string(b)
		}
		_, _ = io.WriteString(out, `{"schema":"tmag/v2"}`)
		return 0
	})
	r := call(s, "POST", "/v2/act", `{"verb":"start","template":"review","dir":"/src/api","worktree":"fix/x","text":"look"}`, c.Token, "", "")
	if r.Code != 200 || strings.Join(got, " ") != "start --json --dir=/src/api --worktree=fix/x -- review -" || text != "look" {
		t.Fatalf("a template start: %d %q %q", r.Code, got, text)
	}
	r = call(s, "POST", "/v2/act", `{"verb":"start","agent":"codex","dir":"/src/api"}`, c.Token, "", "")
	if r.Code != 200 || strings.Join(got, " ") != "start --json --dir=/src/api -- codex" || text != "" {
		t.Fatalf("an agent start: %d %q", r.Code, got)
	}
	r = call(s, "POST", "/v2/act", `{"verb":"start","agent":"pi","dir":"/src/api","resume":true}`, c.Token, "", "")
	if r.Code != 200 || strings.Join(got, " ") != "start --json --dir=/src/api --resume -- pi" || text != "" {
		t.Fatalf("a resume: %d %q", r.Code, got)
	}
	got = nil
	for _, b := range []string{
		`{"verb":"start","agent":"sh","dir":"/src"}`,
		`{"verb":"start","template":"claude","dir":"/src"}`,
		`{"verb":"start","template":"--version","dir":"/src"}`,
		`{"verb":"start","agent":"claude","template":"review","dir":"/src"}`,
		`{"verb":"start","agent":"claude","dir":"src"}`,
		`{"verb":"start","agent":"claude"}`,
		`{"verb":"start","agent":"claude","dir":"/src","target":"%1"}`,
		`{"verb":"start","agent":"claude","dir":"/src","command":"rm -rf /"}`,
	} {
		if res := call(s, "POST", "/v2/act", b, c.Token, "", ""); res.Code != 400 {
			t.Errorf("%s: %d", b, res.Code)
		}
	}
	if got != nil {
		t.Fatalf("an invalid start reached the local CLI: %q", got)
	}
}

// Keys name the screen they answer and the keys, which stay literal.
func TestKeysNameTheirScreen(t *testing.T) {
	var got []string
	s, _, c := fixture(t, func(ctx context.Context, args []string, in io.Reader, out, stderr io.Writer) int {
		got = args
		_, _ = io.WriteString(out, `{"schema":"tmag/v2"}`)
		return 0
	})
	r := call(s, "POST", "/v2/act", `{"verb":"keys","target":"%3","screen":"abc","text":"yes","keys":["Enter","--json"]}`, c.Token, "", "")
	if r.Code != 200 || strings.Join(got, " ") != "keys --json --screen=abc --text=yes -- %3 Enter --json" {
		t.Fatalf("keys: %d %q", r.Code, got)
	}
	got = nil
	for _, b := range []string{`{"verb":"keys","target":"%3","keys":["Enter"]}`, `{"verb":"keys","screen":"abc","keys":["Enter"]}`} {
		if res := call(s, "POST", "/v2/act", b, c.Token, "", ""); res.Code != 400 {
			t.Errorf("%s: %d", b, res.Code)
		}
	}
	if got != nil {
		t.Fatalf("invalid keys reached the local CLI: %q", got)
	}
}

// info names every key keys presses, so that a client offers those and no
// other: the named keys, then each printable ASCII character but space.
func TestInfoNamesTheKeys(t *testing.T) {
	s, _, c := fixture(t, func(context.Context, []string, io.Reader, io.Writer, io.Writer) int { return 0 })
	var info struct{ Keys []string }
	if res := call(s, "GET", "/v2/info", "", c.Token, "", ""); res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &info) != nil {
		t.Fatalf("info: %d %s", res.Code, res.Body)
	}
	n := len(query.NamedKeys)
	if len(info.Keys) != n+94 || !slices.Equal(info.Keys[:n], query.NamedKeys) {
		t.Fatalf("info names the keys %q", info.Keys)
	}
	for i, k := range info.Keys[n:] {
		if k != string(rune('!'+i)) {
			t.Fatalf("info names the characters %q", info.Keys[n:])
		}
	}
}

// A changes read names its target, and a file, literally.
func TestChangesNameTheirTarget(t *testing.T) {
	var got []string
	s, _, c := fixture(t, func(ctx context.Context, args []string, in io.Reader, out, stderr io.Writer) int {
		got = args
		_, _ = io.WriteString(out, `{"schema":"tmag/v2"}`)
		return 0
	})
	if r := call(s, "GET", "/v2/changes?target=--json&file=a.go", "", c.Token, "", ""); r.Code != 200 || strings.Join(got, " ") != "changes --json --file=a.go -- --json" {
		t.Fatalf("changes: %d %q", r.Code, got)
	}
	if r := call(s, "GET", "/v2/changes?target=a&base=-p&file=b", "", c.Token, "", ""); r.Code != 200 || strings.Join(got, " ") != "changes --json --file=b --base=-p -- a" {
		t.Fatalf("changes since a base: %d %q", r.Code, got)
	}
	if r := call(s, "GET", "/v2/changes?target=a&base=", "", c.Token, "", ""); r.Code != 200 || strings.Join(got, " ") != "changes --json --base= -- a" {
		t.Fatalf("changes since an empty base: %d %q", r.Code, got)
	}
	if r := call(s, "GET", "/v2/changes", "", c.Token, "", ""); r.Code != 400 {
		t.Fatalf("changes without a target: %d", r.Code)
	}
	if r := call(s, "GET", "/v2/changes?dir=/w/--json&base=main", "", c.Token, "", ""); r.Code != 200 || strings.Join(got, " ") != "changes --json --base=main --dir=/w/--json" {
		t.Fatalf("changes of a directory: %d %q", r.Code, got)
	}
	got = nil
	if r := call(s, "GET", "/v2/changes?dir=/w&target=a", "", c.Token, "", ""); r.Code != 400 || got != nil {
		t.Fatalf("changes of a target and a directory: %d %q", r.Code, got)
	}
}

// A list read with calls=1 lists what each session runs too, and takes no
// other value.
func TestListWithCallsRelaysItsFlag(t *testing.T) {
	var got []string
	s, _, c := fixture(t, func(ctx context.Context, args []string, in io.Reader, out, stderr io.Writer) int {
		got = args
		_, _ = io.WriteString(out, `{"schema":"tmag/v2"}`)
		return 0
	})
	if r := call(s, "GET", "/v2/list?calls=1", "", c.Token, "", ""); r.Code != 200 || strings.Join(got, " ") != "list --json --calls" {
		t.Fatalf("list with calls: %d %q", r.Code, got)
	}
	if r := call(s, "GET", "/v2/list", "", c.Token, "", ""); r.Code != 200 || strings.Join(got, " ") != "list --json" {
		t.Fatalf("list: %d %q", r.Code, got)
	}
	got = nil
	for _, q := range []string{"calls=0", "calls=", "calls=true"} {
		if r := call(s, "GET", "/v2/list?"+q, "", c.Token, "", ""); r.Code != 400 || got != nil {
			t.Fatalf("list?%s: %d %q", q, r.Code, got)
		}
	}
}

// A dirs read takes a directory literally, or none for where agents ran.
func TestDirsNameTheirDirectory(t *testing.T) {
	var got []string
	s, _, c := fixture(t, func(ctx context.Context, args []string, in io.Reader, out, stderr io.Writer) int {
		got = args
		_, _ = io.WriteString(out, `{"schema":"tmag/v2"}`)
		return 0
	})
	if r := call(s, "GET", "/v2/dirs?dir=--json", "", c.Token, "", ""); r.Code != 200 || strings.Join(got, " ") != "dirs --json -- --json" {
		t.Fatalf("dirs of a directory: %d %q", r.Code, got)
	}
	if r := call(s, "GET", "/v2/dirs", "", c.Token, "", ""); r.Code != 200 || strings.Join(got, " ") != "dirs --json" {
		t.Fatalf("dirs: %d %q", r.Code, got)
	}
}

// Allowed hosts and origins take what people paste: an origin keeps the form a
// browser sends, and a value holding more than a host or an origin is refused
// with the flag that says what it meant.
func TestAllowedHostsAndOriginsTakeWhatPeoplePaste(t *testing.T) {
	store := auth.Store{Dir: t.TempDir()}
	run := func(_ context.Context, _ []string, _ io.Reader, out, _ io.Writer) int {
		_, _ = io.WriteString(out, `{"schema":"tmag/v2","sessions":[]}`)
		return 0
	}
	for _, c := range []struct {
		hosts, origins []string
		err            string
	}{
		{hosts: []string{"https://Box.example.ts.net/"}, err: "--host box.example.ts.net"},
		{hosts: []string{"http://box.example:8080/v2/info"}, err: "--host box.example:8080"},
		{hosts: []string{"a b"}, err: `--host "a b" is not a host`},
		{origins: []string{"https://client.example/app?x=1"}, err: "--origin https://client.example"},
		{origins: []string{"https://me@client.example"}, err: "--origin https://client.example"},
		{origins: []string{"https://client.example//"}, err: "--origin https://client.example"},
		{origins: []string{"*"}, err: `--origin "*" is not an origin`},
		{origins: []string{"client.example"}, err: `--origin "client.example" is not an origin`},
		{origins: []string{"ftp://client.example"}, err: "is not an origin"},
		{origins: []string{"https:client.example"}, err: `--origin "https:client.example" is not an origin`},
		{origins: []string{`https://evil.example\@client.example`}, err: "--origin https://evil.example"},
		{origins: []string{"https://a@b@client.example"}, err: "--origin https://client.example"},
		{origins: []string{"https://ex%41mple.example"}, err: "is not an origin"},
		{origins: []string{"https://client .example"}, err: "is not an origin"},
		{hosts: []string{"box%2Eexample"}, err: "is not a host"},
		{hosts: []string{"$(id).example"}, err: `--host "$(id).example" is not a host`},
		{hosts: []string{"https://$(id).example/"}, err: "is not a host"},
		{origins: []string{"https://$(id).example"}, err: "is not an origin"},
		{origins: []string{"http://0x7f.1"}, err: "is not an origin"},
		{origins: []string{"https://[::1]:8443/app"}, err: "--origin 'https://[::1]:8443'"},
		{origins: []string{"https://client.example#"}, err: "--origin https://client.example"},
		{origins: []string{"https://café.example/"}, err: "xn--"},
		{hosts: []string{"café.example"}, err: "xn--"},
	} {
		if _, err := New(Config{Auth: store, Run: run, Hosts: c.hosts, Origins: c.origins}); err == nil || !strings.Contains(err.Error(), c.err) {
			t.Errorf("hosts %q origins %q: %v, want %q", c.hosts, c.origins, err, c.err)
		}
	}
	c, err := store.Issue(context.Background(), "test client", 0)
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(Config{Auth: store, Run: run, Hosts: []string{"BOX.example:08443"}, Origins: []string{"HTTPS://Client.Example:0443/", "http://Page.Example:80", "http://page.example:8080", "https://[2001:0DB8:0:0:0:0:0:1]/", "http://[::ffff:192.0.2.1]:8080"}})
	if err != nil {
		t.Fatal(err)
	}
	for _, origin := range []string{"https://client.example", "http://page.example", "http://page.example:8080", "https://[2001:db8::1]", "http://[::ffff:c000:201]:8080"} {
		if w := call(s, "GET", "/v2/list", "", c.Token, "box.example:8443", origin); w.Code != 200 {
			t.Errorf("origin %s: %d %s", origin, w.Code, w.Body)
		}
	}
	if w := call(s, "GET", "/v2/list", "", c.Token, "box.example:8443", "https://client.example:8443"); w.Code != 403 {
		t.Errorf("another port of an allowed origin: %d", w.Code)
	}
	if w := call(s, "GET", "/v2/list", "", c.Token, "[::ffff:7f00:1]:7777", "http://[::ffff:7f00:1]:7777"); w.Code != 200 {
		t.Errorf("an IPv4-mapped loopback host and its own origin: %d %s", w.Code, w.Body)
	}
}

// Canonicalization applies to requests as well as configuration, without
// changing the port, scheme or credential gates or the origin echoed by CORS.
func TestCanonicalRequestsPreserveAdmissionGates(t *testing.T) {
	store := auth.Store{Dir: t.TempDir()}
	credential, err := store.Issue(context.Background(), "canonical request client", 0)
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(Config{
		Auth:    store,
		Hosts:   []string{"box.example:8443", "[2001:db8::1]:8443", "tls.example:443", "[::ffff:192.0.2.1]:8443"},
		Origins: []string{"https://client.example", "https://[2001:db8::1]"},
		Run: func(_ context.Context, _ []string, _ io.Reader, out, _ io.Writer) int {
			_, _ = io.WriteString(out, `{"schema":"tmag/v2","sessions":[]}`)
			return 0
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name, host, origin string
		unauthorized       bool
		status             int
	}{
		{name: "name and port", host: "BOX.EXAMPLE:08443", origin: "HTTPS://CLIENT.EXAMPLE:0443/", status: http.StatusOK},
		{name: "expanded IPv6", host: "[2001:0DB8:0:0:0:0:0:1]:08443", origin: "https://[2001:0DB8:0:0:0:0:0:1]:0443/", status: http.StatusOK},
		{name: "host keeps explicit default port", host: "TLS.EXAMPLE:00443", origin: "https://client.example:443", status: http.StatusOK},
		{name: "host default port cannot be omitted", host: "tls.example", origin: "https://client.example", status: http.StatusForbidden},
		{name: "mapped configured host uses browser hex", host: "[::ffff:c000:201]:8443", origin: "https://client.example", status: http.StatusOK},
		{name: "mapped configured host keeps port", host: "[::ffff:c000:201]", origin: "https://client.example", status: http.StatusForbidden},
		{name: "mapped loopback origin is the listener's own", host: "[::ffff:7f00:1]:7777", origin: "http://[::FFFF:127.0.0.1]:7777", status: http.StatusOK},
		{name: "same origin host default port", host: "LOCALHOST:00080", origin: "http://localhost", status: http.StatusOK},
		{name: "same origin origin default port", host: "localhost", origin: "http://LOCALHOST:00080/", status: http.StatusOK},
		{name: "different host port", host: "box.example:08444", origin: "https://client.example", status: http.StatusForbidden},
		{name: "different origin port", host: "box.example:8443", origin: "https://client.example:08444", status: http.StatusForbidden},
		{name: "different scheme", host: "box.example:8443", origin: "http://client.example:80", status: http.StatusForbidden},
		{name: "opaque origin", host: "box.example:8443", origin: "null", status: http.StatusForbidden},
		{name: "empty query", host: "box.example:8443", origin: "https://client.example?", status: http.StatusForbidden},
		{name: "fragment after slash", host: "box.example:8443", origin: "https://client.example/#", status: http.StatusForbidden},
		{name: "canonicalization needs credentials", host: "BOX.EXAMPLE:08443", origin: "HTTPS://CLIENT.EXAMPLE:0443/", unauthorized: true, status: http.StatusUnauthorized},
	} {
		t.Run(c.name, func(t *testing.T) {
			token := credential.Token
			if c.unauthorized {
				token = ""
			}
			w := call(s, "GET", "/v2/list", "", token, c.host, c.origin)
			if w.Code != c.status {
				t.Fatalf("status %d: %s; want %d", w.Code, w.Body, c.status)
			}
			if w.Code == http.StatusOK && w.Header().Get("Access-Control-Allow-Origin") != c.origin {
				t.Fatalf("CORS echoed %q; want request origin %q", w.Header().Get("Access-Control-Allow-Origin"), c.origin)
			}
		})
	}
}

// A refused Host or Origin is named in serve's log once, with the flag that
// would admit it when it could be the person's, and the log names a bounded
// number of them whatever reaches the listener.
func TestRefusalsAreNamedOnceWithTheFlagThatAdmits(t *testing.T) {
	store := auth.Store{Dir: t.TempDir()}
	c, err := store.Issue(context.Background(), "test client", 0)
	if err != nil {
		t.Fatal(err)
	}
	var logged strings.Builder
	s, err := New(Config{Auth: store, Run: func(context.Context, []string, io.Reader, io.Writer, io.Writer) int { return 0 }, Log: log.New(&logged, "", 0)})
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range []struct {
		host, origin, message string
	}{
		{"box.example.ts.net", "", "host is not allowed"},
		{"box.example.ts.net", "", "host is not allowed"},
		{"localhost", "https://Page.example", "origin is not allowed"},
		{"localhost:7777", "https://localhost:7777", "origin is not allowed"},
		{"localhost", "null", "origin is not allowed"},
		{"$(id).example", "", "host is not allowed"},
		{"localhost", "https://$(id).example", "origin is not allowed"},
		{"localhost", "https://[2001:db8::1]:8443", "origin is not allowed"},
		{strings.Repeat("h", 1000) + ".example", "", "host is not allowed"},
	} {
		w := call(s, "GET", "/v2/list", "", c.Token, v.host, v.origin)
		if w.Code != 403 || !strings.Contains(w.Body.String(), v.message) {
			t.Errorf("host %q origin %q: %d %s, want 403 %q", v.host, v.origin, w.Code, w.Body, v.message)
		}
	}
	lines := strings.Split(strings.TrimSuffix(logged.String(), "\n"), "\n")
	const keys = " (prefix + M-r takes its flags from @tmag-serve)"
	want := []string{
		`refused Host "box.example.ts.net": if it is your tunnel's host, start tmag serve with --host box.example.ts.net` + keys,
		`refused Origin "https://Page.example": if it is your client's page, start tmag serve with --origin https://page.example` + keys,
		`refused Origin "https://localhost:7777": if it is your client's page, start tmag serve with --origin https://localhost:7777` + keys,
		`refused Origin "null"`,
		`refused Host "$(id).example"`,
		`refused Origin "https://$(id).example"`,
		`refused Origin "https://[2001:db8::1]:8443": if it is your client's page, start tmag serve with --origin 'https://[2001:db8::1]:8443'` + keys,
		`refused Host "` + strings.Repeat("h", maxRefused) + `"`,
	}
	if !slices.Equal(lines, want) {
		t.Fatalf("logged\n%s\nwant\n%s", strings.Join(lines, "\n"), strings.Join(want, "\n"))
	}
	for i := range 2 * maxRefusals {
		call(s, "GET", "/v2/list", "", c.Token, fmt.Sprintf("h%d.example", i), "")
	}
	lines = strings.Split(strings.TrimSuffix(logged.String(), "\n"), "\n")
	if len(lines) != maxRefusals+1 || !strings.HasSuffix(lines[maxRefusals], "the next ones go unnamed") {
		t.Fatalf("logged %d lines, ending %q; want %d refusals and a last line", len(lines), lines[len(lines)-1], maxRefusals)
	}
}

// A host is compared in the one form a browser writes it, whose characters a
// shell takes literally; anything else is no host.
func TestCanonicalHostIsTheFormBrowsersSend(t *testing.T) {
	for in, want := range map[string]string{
		"Box.Example.ts.net":             "box.example.ts.net",
		"box.example:08443":              "box.example:8443",
		"box.example:":                   "box.example",
		"my_box.local.":                  "my_box.local.",
		"127.0.0.1:7777":                 "127.0.0.1:7777",
		"[2001:0DB8::0001]:443":          "[2001:db8::1]:443",
		"[::1]":                          "[::1]",
		"localhost":                      "localhost",
		"1password.example":              "1password.example",
		"$(id).example":                  "",
		"a;b":                            "",
		"box example":                    "",
		"":                               "",
		"..":                             "",
		"1.2.3":                          "",
		"0x7f.1":                         "",
		"01.2.3.4":                       "",
		"::1":                            "",
		"[::ffff:127.0.0.1]":             "[::ffff:7f00:1]",
		"[::FFFF:7F00:1]:7777":           "[::ffff:7f00:1]:7777",
		"[fe80::1%25eth0]":               "",
		"[1.2.3.4]":                      "",
		"box.example:65536":              "",
		"box.example:+80":                "",
		"box.example:http":               "",
		strings.Repeat("a.", 127) + "aa": "",
	} {
		got, ok := canonicalHost(in)
		if got != want || ok != (want != "") {
			t.Errorf("canonicalHost(%q) = %q, %v; want %q", in, got, ok, want)
		}
	}
}

// localCLI fakes the local CLI for tests of shared watches: the documents of
// the watch that runs are the test's to write, and a list answers with what
// the test's list gives; each counts how often it ran.
type localCLI struct {
	mu      sync.Mutex
	docs    chan string // what the running watch writes; closed, it ends
	watches []string    // the arguments of every watch started
	lists   int
	list    func() (string, int) // a list's document and exit code
	stopped chan string          // the arguments of each watch that returned
}

func newLocalCLI() *localCLI {
	return &localCLI{docs: make(chan string), stopped: make(chan string, 16)}
}

func (l *localCLI) run(ctx context.Context, args []string, _ io.Reader, out, _ io.Writer) int {
	l.mu.Lock()
	docs, list := l.docs, l.list
	switch args[0] {
	case "watch":
		l.watches = append(l.watches, strings.Join(args, " "))
	case "list":
		l.lists++
	}
	l.mu.Unlock()
	if args[0] == "list" {
		doc, code := list()
		_, _ = io.WriteString(out, doc+"\n")
		return code
	}
	defer func() { l.stopped <- strings.Join(args, " ") }()
	for {
		select {
		case <-ctx.Done():
			return 0
		case doc, ok := <-docs:
			if !ok {
				return 0
			}
			if _, err := io.WriteString(out, doc+"\n"); err != nil {
				return 1
			}
		}
	}
}

// write has the running watch write docs, each once it took the last.
func (l *localCLI) write(t *testing.T, docs ...string) {
	t.Helper()
	l.mu.Lock()
	ch := l.docs
	l.mu.Unlock()
	for _, doc := range docs {
		select {
		case ch <- doc:
		case <-time.After(5 * time.Second):
			t.Fatalf("no watch runs to write %s", doc)
		}
	}
}

func (l *localCLI) counts() (watches []string, lists int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Clone(l.watches), l.lists
}

// noneStopped checks that no watch has returned.
func (l *localCLI) noneStopped(t *testing.T) {
	t.Helper()
	select {
	case args := <-l.stopped:
		t.Fatalf("%s stopped", args)
	default:
	}
}

// stops waits for a watch to return, as it does soon after its last
// subscription ends.
func (l *localCLI) stops(t *testing.T) {
	t.Helper()
	select {
	case <-l.stopped:
	case <-time.After(time.Second):
		t.Fatal("the local watch outlived its last subscription")
	}
}

func snapshotDoc(seq int) string {
	return fmt.Sprintf(`{"panes":[{"id":"%%%d"}],"schema":"tmag/v2","seq":%d,"sessions":[],"type":"snapshot"}`, seq, seq)
}
func eventDoc(seq int) string {
	return fmt.Sprintf(`{"event":{"seq":%d},"schema":"tmag/v2","type":"event"}`, seq)
}
func panesDoc(pane string) string {
	return `{"panes":[{"id":"` + pane + `"}],"schema":"tmag/v2","type":"panes"}`
}
func listDoc(seq int) string {
	return fmt.Sprintf(`{"caller":{"credential":"0123"},"panes":[],"schema":"tmag/v2","seq":%d,"sessions":[]}`, seq)
}

// sseFrame is a doc frame of a watch's stream.
type sseFrame struct{ id, data string }

// sseStream is a client's subscription to /v2/watch, read as it comes.
type sseStream struct {
	frames chan sseFrame // closed at the stream's end
	stop   context.CancelFunc
}

// subscribe opens a watch at path with token, and a header given as its
// name and value.
func subscribe(t *testing.T, base, path, token string, header ...string) *sseStream {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, base+path, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	if len(header) == 2 {
		req.Header.Set(header[0], header[1])
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusOK {
		t.Fatalf("watch %s: %d", path, res.StatusCode)
	}
	s := &sseStream{frames: make(chan sseFrame, 4096), stop: cancel}
	go func() {
		defer close(s.frames)
		defer res.Body.Close()
		sc := bufio.NewScanner(res.Body)
		sc.Buffer(make([]byte, 64<<10), 16<<20)
		var f sseFrame
		var event string
		for sc.Scan() {
			line := sc.Text()
			switch {
			case line == "":
				if event == "doc" {
					s.frames <- f
				}
				f, event = sseFrame{}, ""
			case strings.HasPrefix(line, "id: "):
				f.id = strings.TrimPrefix(line, "id: ")
			case strings.HasPrefix(line, "event: "):
				event = strings.TrimPrefix(line, "event: ")
			case strings.HasPrefix(line, "data: "):
				f.data = strings.TrimPrefix(line, "data: ")
			}
		}
	}()
	return s
}

// expect reads the stream's next frames, which are docs, in order.
func (s *sseStream) expect(t *testing.T, docs ...string) {
	t.Helper()
	for _, doc := range docs {
		select {
		case f, ok := <-s.frames:
			if !ok {
				t.Fatalf("the stream ended before %s", doc)
			}
			if f.data != doc {
				t.Fatalf("frame %s, want %s", f.data, doc)
			}
			var d struct {
				Type  string
				Seq   int
				Event struct{ Seq int }
			}
			_ = json.Unmarshal([]byte(doc), &d)
			id := ""
			switch d.Type {
			case "snapshot":
				id = fmt.Sprint(d.Seq)
			case "event":
				id = fmt.Sprint(d.Event.Seq)
			}
			if f.id != id {
				t.Fatalf("frame %s has id %q, want %q", f.data, f.id, id)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("no frame %s", doc)
		}
	}
}

// ends checks that the stream ends within d, with no frame more.
func (s *sseStream) ends(t *testing.T, d time.Duration) {
	t.Helper()
	select {
	case f, ok := <-s.frames:
		if ok {
			t.Fatalf("frame %s, want the stream's end", f.data)
		}
	case <-time.After(d):
		t.Fatal("the stream did not end")
	}
}

// watchServer is a Server on a localCLI behind a listener, with three
// credentials of its own.
func watchServer(t *testing.T, l *localCLI) (base string, store auth.Store, tokens [3]auth.Issued) {
	t.Helper()
	s, store, c := fixture(t, l.run)
	tokens[0] = c
	for i := 1; i < len(tokens); i++ {
		var err error
		if tokens[i], err = store.Issue(context.Background(), fmt.Sprint("device ", i), 0); err != nil {
			t.Fatal(err)
		}
	}
	hs := httptest.NewServer(s)
	// Registered before any subscription's, this runs after their ends.
	t.Cleanup(hs.Close)
	return hs.URL, store, tokens
}

// Subscriptions that run at once share one local watch. One that joins it
// takes a snapshot as list --json reads it, which its stream goes on from
// without a gap or an event twice; one that resumes after an event the
// watch sent replays what followed it, and the latest panes, from the watch.
func TestWatchesShareOneLocalWatch(t *testing.T) {
	l := newLocalCLI()
	listing, listed := make(chan struct{}), make(chan struct{})
	l.list = func() (string, int) {
		close(listing)
		<-listed
		return listDoc(8), 0
	}
	base, _, c := watchServer(t, l)
	one := subscribe(t, base, "/v2/watch", c[0].Token)
	l.write(t, snapshotDoc(5), eventDoc(6), eventDoc(7))
	one.expect(t, snapshotDoc(5), eventDoc(6), eventDoc(7))

	two := subscribe(t, base, "/v2/watch", c[1].Token)
	<-listing
	// Events the watch sends while the list reads reach the joining
	// subscription after its snapshot, those it shows skipped.
	l.write(t, eventDoc(8), eventDoc(9))
	one.expect(t, eventDoc(8), eventDoc(9))
	close(listed)
	two.expect(t, `{"panes":[],"schema":"tmag/v2","seq":8,"sessions":[],"type":"snapshot"}`, eventDoc(9))
	l.write(t, eventDoc(10))
	one.expect(t, eventDoc(10))
	two.expect(t, eventDoc(10))

	three := subscribe(t, base, "/v2/watch?since=7", c[2].Token)
	three.expect(t, eventDoc(8), eventDoc(9), eventDoc(10), panesDoc("%5"))
	l.write(t, panesDoc("%6"), eventDoc(11))
	for _, s := range []*sseStream{one, two, three} {
		s.expect(t, panesDoc("%6"), eventDoc(11))
	}
	if watches, lists := l.counts(); !slices.Equal(watches, []string{"watch"}) || lists != 1 {
		t.Fatalf("three subscriptions ran watches %q and %d lists", watches, lists)
	}
	l.noneStopped(t)
}

// A subscription that ends, or whose credential is revoked, leaves the
// others on the watch they share; the last one to end stops it, and the
// next subscription starts another.
func TestAWatchOutlivesAllButItsLastSubscription(t *testing.T) {
	l := newLocalCLI()
	l.list = func() (string, int) { return listDoc(2), 0 }
	base, store, c := watchServer(t, l)
	one := subscribe(t, base, "/v2/watch?since=1", c[0].Token)
	l.write(t, eventDoc(2))
	one.expect(t, eventDoc(2))
	two := subscribe(t, base, "/v2/watch", c[1].Token)
	two.expect(t, `{"panes":[],"schema":"tmag/v2","seq":2,"sessions":[],"type":"snapshot"}`)

	one.stop()
	l.write(t, eventDoc(3))
	two.expect(t, eventDoc(3))
	l.noneStopped(t)

	three := subscribe(t, base, "/v2/watch?since=3", c[2].Token)
	if _, err := store.Revoke(context.Background(), c[1].ID, false); err != nil {
		t.Fatal(err)
	}
	two.ends(t, 3*time.Second)
	l.write(t, eventDoc(4))
	three.expect(t, eventDoc(4))
	l.noneStopped(t)

	three.stop()
	l.stops(t)
	four := subscribe(t, base, "/v2/watch?since=4", c[0].Token)
	l.write(t, eventDoc(5))
	four.expect(t, eventDoc(5))
	if watches, lists := l.counts(); !slices.Equal(watches, []string{"watch --since 1", "watch --since 4"}) || lists != 1 {
		t.Fatalf("watches %q and %d lists", watches, lists)
	}
}

// stalledWriter is a client that reads a stream's first write, then
// nothing until stall closes.
type stalledWriter struct {
	header http.Header
	stall  chan struct{}
	data   strings.Builder
}

func (w *stalledWriter) Header() http.Header { return w.header }
func (w *stalledWriter) WriteHeader(int)     {}
func (w *stalledWriter) Flush()              {}
func (w *stalledWriter) Write(b []byte) (int, error) {
	if w.data.Len() > 0 {
		<-w.stall
	}
	return w.data.Write(b)
}

// A subscription that falls behind ends alone, after what it had pending,
// and the watch goes on for the others without waiting for it.
func TestASlowSubscriptionEndsAlone(t *testing.T) {
	l := newLocalCLI()
	listing := make(chan struct{})
	l.list = func() (string, int) { close(listing); return listDoc(1), 0 }
	s, _, c := fixture(t, l.run)
	hs := httptest.NewServer(s)
	t.Cleanup(hs.Close)
	fast := subscribe(t, hs.URL, "/v2/watch", c.Token)
	l.write(t, snapshotDoc(1))
	fast.expect(t, snapshotDoc(1))

	slow := &stalledWriter{header: http.Header{}, stall: make(chan struct{})}
	r := httptest.NewRequest(http.MethodGet, "http://localhost/v2/watch", nil)
	r.Header.Set("Authorization", "Bearer "+c.Token)
	done := make(chan struct{})
	go func() { defer close(done); s.ServeHTTP(slow, r) }()
	<-listing
	last := 1
	for last < 1+pending+64 {
		var docs []string
		for range 64 {
			last++
			docs = append(docs, eventDoc(last))
		}
		l.write(t, docs...)
		fast.expect(t, docs...)
	}
	close(slow.stall)
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the slow subscription did not end")
	}
	got := slow.data.String()
	if !strings.Contains(got, "id: 1\n") || !strings.Contains(got, fmt.Sprintf("id: %d\n", 1+pending)) || strings.Contains(got, fmt.Sprintf("id: %d\n", 2+pending)) {
		t.Fatalf("the slow subscription sent %d frames, ending %q", strings.Count(got, "event: doc"), got[max(0, len(got)-200):])
	}
	l.write(t, eventDoc(last+1))
	fast.expect(t, eventDoc(last+1))
	if watches, _ := l.counts(); len(watches) != 1 {
		t.Fatalf("watches %q", watches)
	}
	l.noneStopped(t)
}

// A watch that ends ends every subscription to it, after its last document,
// an error as a watch sends one too; the next subscription starts another.
func TestAWatchThatEndsEndsItsSubscriptions(t *testing.T) {
	l := newLocalCLI()
	l.list = func() (string, int) { return listDoc(1), 0 }
	base, _, c := watchServer(t, l)
	one := subscribe(t, base, "/v2/watch", c[0].Token)
	l.write(t, snapshotDoc(1))
	one.expect(t, snapshotDoc(1))
	two := subscribe(t, base, "/v2/watch", c[1].Token)
	two.expect(t, `{"panes":[],"schema":"tmag/v2","seq":1,"sessions":[],"type":"snapshot"}`)
	failed := `{"error":{"code":"records_unavailable","message":"unreadable"},"schema":"tmag/v2"}`
	l.write(t, failed)
	l.mu.Lock()
	close(l.docs)
	l.docs = make(chan string)
	l.mu.Unlock()
	for _, s := range []*sseStream{one, two} {
		s.expect(t, failed)
		s.ends(t, time.Second)
	}
	l.stops(t)
	three := subscribe(t, base, "/v2/watch", c[2].Token)
	l.write(t, snapshotDoc(2))
	three.expect(t, snapshotDoc(2))
	if watches, _ := l.counts(); !slices.Equal(watches, []string{"watch", "watch"}) {
		t.Fatalf("watches %q", watches)
	}
}

// A subscription whose snapshot cannot be read ends alone, with the error
// a watch would have sent, if it has one.
func TestASubscriptionWhoseSnapshotFailsEndsAlone(t *testing.T) {
	l := newLocalCLI()
	base, _, c := watchServer(t, l)
	one := subscribe(t, base, "/v2/watch", c[0].Token)
	l.write(t, snapshotDoc(1))
	one.expect(t, snapshotDoc(1))
	failed := `{"error":{"code":"records_unavailable","message":"unreadable"},"schema":"tmag/v2"}`
	for _, v := range []struct {
		doc  string
		code int
		want []string
	}{{failed, 1, []string{failed}}, {"not a document", 0, nil}} {
		l.mu.Lock()
		l.list = func() (string, int) { return v.doc, v.code }
		l.mu.Unlock()
		two := subscribe(t, base, "/v2/watch", c[1].Token)
		two.expect(t, v.want...)
		two.ends(t, time.Second)
	}
	l.write(t, eventDoc(2))
	one.expect(t, eventDoc(2))
	if watches, lists := l.counts(); len(watches) != 1 || lists != 2 {
		t.Fatalf("watches %q and %d lists", watches, lists)
	}
	l.noneStopped(t)
}

// A subscription replays from the watch only after an event the watch
// vouches it kept every event since, up to its last; after any other
// cursor, or none, it takes a snapshot.
func TestResumingReplaysOnlyWhatTheWatchKept(t *testing.T) {
	l := newLocalCLI()
	l.list = func() (string, int) { return listDoc(1000), 0 }
	base, _, c := watchServer(t, l)
	one := subscribe(t, base, "/v2/watch", c[0].Token)
	l.write(t, snapshotDoc(10))
	one.expect(t, snapshotDoc(10))
	last := 10
	for last < 10+keptEvents+88 {
		var docs []string
		for range 64 {
			last++
			docs = append(docs, eventDoc(last))
		}
		l.write(t, docs...)
		one.expect(t, docs...)
	}
	first := last - keptEvents // the first kept event follows it
	snapshot := `{"panes":[],"schema":"tmag/v2","seq":1000,"sessions":[],"type":"snapshot"}`
	lists := 0
	for _, v := range []struct {
		path   string
		header []string
		from   int // the first event replayed, or 0 for a snapshot
	}{
		{"/v2/watch?since=" + fmt.Sprint(first), nil, first + 1},
		{"/v2/watch", []string{"Last-Event-ID", fmt.Sprint(last - 3)}, last - 2},
		{"/v2/watch?since=" + fmt.Sprint(last), nil, last + 1},
		{"/v2/watch?since=" + fmt.Sprint(first-1), nil, 0},
		{"/v2/watch?since=" + fmt.Sprint(last+1), nil, 0},
		{"/v2/watch?since=0", nil, 0},
		{"/v2/watch", nil, 0},
	} {
		s := subscribe(t, base, v.path, c[1].Token, v.header...)
		if v.from == 0 {
			s.expect(t, snapshot)
			lists++
		} else {
			for seq := v.from; seq <= last; seq++ {
				s.expect(t, eventDoc(seq))
			}
			s.expect(t, panesDoc("%10"))
		}
		s.stop()
		if _, n := l.counts(); n != lists {
			t.Fatalf("%s %v: %d lists, want %d", v.path, v.header, n, lists)
		}
	}
	if watches, _ := l.counts(); len(watches) != 1 {
		t.Fatalf("watches %q", watches)
	}
}

// A snapshot the watch sends while a joining subscription takes its own
// replaces it: the events after it are sent, not skipped.
func TestAReplacementSnapshotResetsWhatASubscriptionSkips(t *testing.T) {
	l := newLocalCLI()
	listing, listed := make(chan struct{}), make(chan struct{})
	l.list = func() (string, int) {
		close(listing)
		<-listed
		return listDoc(8), 0
	}
	base, _, c := watchServer(t, l)
	one := subscribe(t, base, "/v2/watch", c[0].Token)
	l.write(t, snapshotDoc(5), eventDoc(6))
	one.expect(t, snapshotDoc(5), eventDoc(6))
	two := subscribe(t, base, "/v2/watch", c[1].Token)
	<-listing
	docs := []string{eventDoc(7), eventDoc(8), snapshotDoc(7), eventDoc(8), eventDoc(9)}
	l.write(t, docs...)
	one.expect(t, docs...)
	close(listed)
	two.expect(t, `{"panes":[],"schema":"tmag/v2","seq":8,"sessions":[],"type":"snapshot"}`, snapshotDoc(7), eventDoc(8), eventDoc(9))
}

// The snapshot a joining subscription sends is the document a watch would
// have sent of what list --json read, and the pane list a resuming one
// replays from a snapshot is the panes document a watch sends, byte for
// byte.
func TestJoiningDocumentsAreTheWatchsOwn(t *testing.T) {
	encode := func(doc map[string]any) string {
		// As internal/cli's emit and watch write documents.
		doc["schema"] = "tmag/v2"
		var b strings.Builder
		enc := json.NewEncoder(&b)
		enc.SetEscapeHTML(false)
		_ = enc.Encode(doc)
		return strings.TrimSuffix(b.String(), "\n")
	}
	sessions := []map[string]any{{"id": "a<b>&c", "cwd": "/tmp/é x", "state": "idle", "requests": []any{map[string]any{"id": "r1"}}}}
	panes := []map[string]any{{"id": "%1", "title": "<script>&amp;", "session": map[string]any{"id": "a<b>&c"}}}
	l := newLocalCLI()
	l.list = func() (string, int) {
		return encode(map[string]any{"seq": 42, "caller": map[string]any{"credential": "0123"}, "sessions": sessions, "panes": panes}), 0
	}
	s, _, _ := fixture(t, l.run)
	snap, ok := s.snapshot(context.Background())
	if want := encode(map[string]any{"type": "snapshot", "seq": 42, "sessions": sessions, "panes": panes}); !ok || snap.seq != 42 || snap.sse != "id: 42\nevent: doc\ndata: "+want+"\n\n" {
		t.Fatalf("snapshot %q, want %s", snap.sse, want)
	}
	_, derived := read([]byte(encode(map[string]any{"type": "snapshot", "seq": 42, "sessions": sessions, "panes": panes})))
	if want := encode(map[string]any{"type": "panes", "panes": panes}); derived.sse != "event: doc\ndata: "+want+"\n\n" {
		t.Fatalf("panes %q, want %s", derived.sse, want)
	}
	if _, derived := read([]byte(encode(map[string]any{"type": "snapshot", "seq": 42, "sessions": sessions}))); derived.sse != "" {
		t.Fatalf("panes %q from a snapshot without panes", derived.sse)
	}
}
