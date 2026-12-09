// Package serve exposes one local tmag instance over the versioned HTTP
// contract. It owns no UI, remote machine inventory or agent state.
package serve

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/auth"
	"github.com/ChrAlpha/tmux-agent-experience/internal/notify"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/query"
	"github.com/ChrAlpha/tmux-agent-experience/internal/transcript"
	"github.com/ChrAlpha/tmux-agent-experience/internal/version"
)

const Schema = "tmag/http/v2"
const actTimeout = 2 * time.Minute

// Runner runs an allowlisted local CLI operation in process, with the owner's
// validated authority. It must honor ctx, including a watch's cancellation.
type Runner func(context.Context, []string, io.Reader, io.Writer, io.Writer) int

type Config struct {
	Auth    auth.Store
	Run     Runner
	Hosts   []string // additional HTTP Host values; loopback is accepted by default
	Origins []string // additional browser origins, compared as a browser sends them
	Version string
	Log     *log.Logger

	// TmuxOptions reads global options of the tmux server serve runs for,
	// in one tmux command, as tmux.Server.Options does; nil reads none.
	TmuxOptions func(ctx context.Context, names ...string) (map[string]string, error)

	// Page is the absolute directory of a page's files, which serve gives
	// to anyone the Host and Origin checks admit, at every path outside
	// /v2/; "" serves none.
	Page string
}
type Server struct {
	cfg     Config
	mux     *http.ServeMux
	refused refusals
	watches hub
}

func New(cfg Config) (*Server, error) {
	if cfg.Auth.Dir == "" || cfg.Run == nil {
		return nil, errors.New("serve needs an authorization store and a local runner")
	}
	hosts := make([]string, len(cfg.Hosts))
	for i, h := range cfg.Hosts {
		host, err := allowedHost(h)
		if err != nil {
			return nil, err
		}
		hosts[i] = host
	}
	origins := make([]string, len(cfg.Origins))
	for i, o := range cfg.Origins {
		origin, err := allowedOrigin(o)
		if err != nil {
			return nil, err
		}
		origins[i] = origin
	}
	cfg.Hosts, cfg.Origins = hosts, origins
	if cfg.Page != "" {
		if err := pageDir(cfg.Page); err != nil {
			return nil, err
		}
	}
	if cfg.Log == nil {
		cfg.Log = log.New(io.Discard, "", 0)
	}
	s := &Server{cfg: cfg, mux: http.NewServeMux(), watches: hub{run: cfg.Run}}
	s.mux.HandleFunc("GET /v2/info", s.info)
	s.mux.HandleFunc("GET /v2/list", s.list)
	s.mux.HandleFunc("GET /v2/inspect", s.inspect)
	s.mux.HandleFunc("GET /v2/request", s.request)
	s.mux.HandleFunc("GET /v2/read", s.read)
	s.mux.HandleFunc("GET /v2/changes", s.changes)
	s.mux.HandleFunc("GET /v2/dirs", s.dirs)
	s.mux.HandleFunc("GET /v2/watch", s.watch)
	s.mux.HandleFunc("POST /v2/act", s.act)
	s.mux.HandleFunc("GET /v2/credentials", s.credentials)
	s.mux.HandleFunc("POST /v2/credentials/pair", s.invite)
	s.mux.HandleFunc("POST /v2/credentials/revoke", s.revoke)
	return s, nil
}

// canonicalHost is h, a host and maybe a port, in the one form a browser
// writes it in Host and Origin: a name in lower case, an IP address in its
// shortest form (an IPv4-mapped IPv6 one in hex, as browsers write it), a
// port as a number. A name holds letters, digits, hyphens,
// underscores and dots only, and its last label is no number, which a browser
// would read as an IPv4 address; ok is false for anything else. So a host in
// this form is also a word a shell takes literally, apart from an IPv6
// address's brackets.
func canonicalHost(h string) (string, bool) {
	name, port := h, ""
	if i := strings.LastIndexByte(h, ':'); i >= 0 && !strings.HasSuffix(h, "]") {
		name, port = h[:i], h[i+1:]
	}
	if inner, ok := strings.CutPrefix(name, "["); ok {
		inner, closed := strings.CutSuffix(inner, "]")
		ip, err := netip.ParseAddr(inner)
		if !closed || err != nil || !ip.Is6() || ip.Zone() != "" {
			return "", false
		}
		name = "[" + ip.String() + "]"
		if ip.Is4In6() {
			b := ip.As16()
			name = fmt.Sprintf("[::ffff:%x:%x]", uint16(b[12])<<8|uint16(b[13]), uint16(b[14])<<8|uint16(b[15]))
		}
	} else if ip, err := netip.ParseAddr(name); err == nil && ip.Is4() {
		name = ip.String()
	} else if hostName(name) {
		name = strings.ToLower(name)
	} else {
		return "", false
	}
	if port == "" {
		return name, true
	}
	n, err := strconv.Atoi(port)
	if err != nil || n > 65535 || strings.Trim(port, "0123456789") != "" {
		return "", false
	}
	return name + ":" + strconv.Itoa(n), true
}

// hostName reports whether s is a host name canonicalHost takes.
func hostName(s string) bool {
	if len(s) > 253 {
		return false
	}
	labels := strings.Split(strings.TrimSuffix(s, "."), ".")
	for _, l := range labels {
		if l == "" || strings.Trim(l, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_") != "" {
			return false
		}
	}
	last := strings.ToLower(labels[len(labels)-1])
	hex, isHex := strings.CutPrefix(last, "0x")
	return strings.Trim(last, "0123456789") != "" && (!isHex || strings.Trim(hex, "0123456789abcdef") != "")
}

// defaultPort is the suffix a scheme's default port leaves on a canonical
// host, which Host and Origin omit.
var defaultPort = map[string]string{"http": ":80", "https": ":443"}

// splitURL splits an http or https URL into its scheme in lower case, its
// host and port, whether userinfo preceded them, and whatever follows them,
// which a backslash starts as a slash does, as browsers read these schemes.
// It is this small on purpose: what an origin may hold is canonicalHost's to
// say, whatever the Go release's URL parser takes.
func splitURL(s string) (scheme, host string, userinfo bool, rest string, ok bool) {
	scheme, after, ok := strings.Cut(s, "://")
	scheme = strings.ToLower(scheme)
	if !ok || (scheme != "http" && scheme != "https") {
		return "", "", false, "", false
	}
	end := strings.IndexAny(after, "/\\?#")
	if end < 0 {
		end = len(after)
	}
	host, rest = after[:end], after[end:]
	if at := strings.LastIndexByte(host, '@'); at >= 0 {
		host, userinfo = host[at+1:], true
	}
	return scheme, host, userinfo, rest, true
}

// urlHost is a URL's host as its Host header and Origin carry it.
func urlHost(scheme, host string) (string, bool) {
	host, ok := canonicalHost(host)
	return strings.TrimSuffix(host, defaultPort[scheme]), ok
}

// shellWord is a canonical host or origin as a word a shell takes literally.
func shellWord(s string) string {
	if strings.ContainsAny(s, "[]") {
		return "'" + s + "'"
	}
	return s
}

// asciiHint tells how to write a host name that is not in ASCII: a browser
// sends its ASCII form, which only a mapping tmag does not carry derives.
func asciiHint(s string) string {
	for i := range len(s) {
		if s[i] >= 0x80 {
			return "; write an internationalized name in the ASCII form a browser sends, xn--..."
		}
	}
	return ""
}

// allowedHost is h, an allowed Host header value, in canonicalHost's form. A
// URL pasted in its place is refused with the host it names.
func allowedHost(h string) (string, error) {
	if scheme, host, _, _, ok := splitURL(h); ok {
		if host, ok := urlHost(scheme, host); ok {
			return "", fmt.Errorf("--host takes a host, not the URL %q: --host %s", h, shellWord(host))
		}
	}
	host, ok := canonicalHost(h)
	if !ok {
		return "", fmt.Errorf("--host %q is not a host, such as box.example.ts.net%s", h, asciiHint(h))
	}
	return host, nil
}

// allowedOrigin is the origin o names, as a browser sends it in Origin: its
// scheme and its host in canonicalHost's form, without the scheme's default
// port or a trailing slash. Anything more after the host is refused with that
// origin.
func allowedOrigin(o string) (string, error) {
	scheme, host, userinfo, rest, ok := splitURL(o)
	if ok {
		host, ok = urlHost(scheme, host)
	}
	if !ok {
		return "", fmt.Errorf("--origin %q is not an origin, such as https://client.example%s", o, asciiHint(o))
	}
	origin := scheme + "://" + host
	if userinfo || (rest != "" && rest != "/") {
		return "", fmt.Errorf("an origin is a scheme and a host, without the rest of %q: --origin %s", o, shellWord(origin))
	}
	return origin, nil
}

// refusals names each refused Host and Origin in serve's log once, with the
// flag that admits it, for the person who set up a tunnel or a page. Whatever
// reaches the listener, it names at most maxRefusals values of maxRefused
// bytes each.
type refusals struct {
	mu   sync.Mutex
	seen map[string]bool
}

const maxRefusals = 32
const maxRefused = 256

// note logs a refused header's value once. A value that could be the
// person's comes with the flag that would admit it, written as a shell takes
// it literally; whether it is theirs is for them to say, since anyone who
// reaches the listener chooses it.
func (rs *refusals) note(l *log.Logger, header, value string) {
	advice := ""
	switch {
	case len(value) > maxRefused:
		value = value[:maxRefused]
	case header == "Host":
		if host, ok := canonicalHost(value); ok {
			advice = "if it is your tunnel's host, start tmag serve with --host " + shellWord(host)
		}
	case header == "Origin":
		if origin, err := allowedOrigin(value); err == nil {
			advice = "if it is your client's page, start tmag serve with --origin " + shellWord(origin)
		}
	}
	rs.mu.Lock()
	key := header + " " + value
	fresh := !rs.seen[key] && len(rs.seen) < maxRefusals
	if fresh {
		if rs.seen == nil {
			rs.seen = map[string]bool{}
		}
		rs.seen[key] = true
	}
	last := fresh && len(rs.seen) == maxRefusals
	rs.mu.Unlock()
	if !fresh {
		return
	}
	line := fmt.Sprintf("refused %s %q", header, value)
	if advice != "" {
		line += ": " + advice + " (prefix + M-r takes its flags from @tmag-serve)"
	}
	l.Print(line)
	if last {
		l.Printf("refused %d hosts and origins; the next ones go unnamed", maxRefusals)
	}
}

// hostOK reports whether a request's Host names loopback or an allowed host.
func (s *Server) hostOK(host string) bool {
	h, ok := canonicalHost(host)
	if !ok {
		return false
	}
	if slices.Contains(s.cfg.Hosts, h) {
		return true
	}
	name := h
	if n, _, err := net.SplitHostPort(h); err == nil {
		name = n
	}
	name = strings.Trim(name, "[]")
	return name == "localhost" || net.ParseIP(name).IsLoopback()
}

// originOK reports whether a request has no Origin, or one that is the
// listener's own or an allowed origin.
func (s *Server) originOK(r *http.Request) bool {
	o := r.Header.Get("Origin")
	if o == "" {
		return true
	}
	origin, err := allowedOrigin(o)
	if err != nil {
		return false
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	if host, ok := canonicalHost(r.Host); ok && origin == scheme+"://"+strings.TrimSuffix(host, defaultPort[scheme]) {
		return true
	}
	return slices.Contains(s.cfg.Origins, origin)
}
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Tmag-API-Schema", Schema)
	w.Header().Set("Vary", "Origin")
	if !s.hostOK(r.Host) {
		s.refused.note(s.cfg.Log, "Host", r.Host)
		fail(w, 403, "forbidden", "host is not allowed")
		return
	}
	if !s.originOK(r) {
		s.refused.note(s.cfg.Log, "Origin", r.Header.Get("Origin"))
		fail(w, 403, "forbidden", "origin is not allowed")
		return
	}
	if o := r.Header.Get("Origin"); o != "" {
		w.Header().Set("Access-Control-Allow-Origin", o)
		w.Header().Set("Access-Control-Expose-Headers", "Tmag-API-Schema")
	}
	if r.Method == http.MethodOptions {
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, Last-Event-ID")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if s.cfg.Page != "" && r.URL.Path != "/v2" && !strings.HasPrefix(r.URL.Path, "/v2/") {
		s.page(w, r)
		return
	}
	if r.URL.Path == "/v2/pair" && r.Method == http.MethodPost {
		s.pair(w, r)
		return
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		unauthorized(w)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	grant, err := s.cfg.Auth.Authenticate(ctx, token)
	cancel()
	if err != nil {
		if errors.Is(err, auth.ErrUnauthorized) {
			unauthorized(w)
		} else {
			fail(w, 503, "authorization_unavailable", "authorization store is unavailable")
		}
		return
	}
	s.mux.ServeHTTP(w, r.WithContext(query.WithOwner(r.Context(), grant)))
}

// pageDir checks that dir is an absolute directory that holds a page.
func pageDir(dir string) error {
	if !filepath.IsAbs(dir) {
		return fmt.Errorf("--page takes an absolute directory, not %s", dir)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return fmt.Errorf("--page: %w", err)
	}
	defer root.Close()
	if info, err := root.Stat("index.html"); err != nil || !info.Mode().IsRegular() {
		return fmt.Errorf("--page: %s holds no index.html", dir)
	}
	return nil
}

// page gives a file of the page's directory, index.html at /, as it is when
// asked: a page updated in place, or its directory replaced, is what the next
// request gets. Nothing outside the directory is reachable, through a
// symbolic link either; a directory is no file, and a dotfile, or a file in a
// dot directory, is none of the page's, as static servers hold them.
func (s *Server) page(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		fail(w, 405, "method", "the page is read with GET")
		return
	}
	name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	if name == "" {
		name = "index.html"
	}
	if strings.HasPrefix(name, ".") || strings.Contains(name, "/.") {
		fail(w, 404, "not_found", "the page has no such file")
		return
	}
	root, err := os.OpenRoot(s.cfg.Page)
	if err != nil {
		fail(w, 503, "page_unavailable", "the page's directory cannot be read")
		return
	}
	defer root.Close()
	f, err := root.Open(name)
	if err != nil {
		fail(w, 404, "not_found", "the page has no such file")
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		fail(w, 404, "not_found", "the page has no such file")
		return
	}
	// A browser asks again whether a file changed, so an update shows on
	// the next load.
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeContent(w, r, name, info.ModTime(), f)
}

func unauthorized(w http.ResponseWriter) {
	w.Header().Set("WWW-Authenticate", `Bearer realm="tmag", error="invalid_token"`)
	fail(w, 401, "unauthorized", "credential is missing, expired or revoked")
}
func fail(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"schema": Schema, "error": map[string]string{"code": code, "message": message}})
}
func body(w http.ResponseWriter, r *http.Request, out any) bool {
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(10 * time.Second))
	defer func() { _ = rc.SetReadDeadline(time.Time{}) }()

	typ, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if typ != "application/json" {
		fail(w, 415, "content_type", "expected application/json")
		return false
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(out); err != nil {
		fail(w, 400, "usage", "invalid JSON request")
		return false
	}
	if err := dec.Decode(new(any)); err != io.EOF {
		fail(w, 400, "usage", "expected one JSON document")
		return false
	}
	return true
}
func (s *Server) pair(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Code string `json:"code"`
	}
	if !body(w, r, &in) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	issued, err := s.cfg.Auth.Redeem(ctx, in.Code)
	if err != nil {
		if errors.Is(err, auth.ErrUnauthorized) {
			fail(w, 403, "pairing", "pairing code is invalid, expired or already used")
		} else {
			fail(w, 503, "authorization_unavailable", "authorization store is unavailable")
		}
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"schema": Schema, "credential": issued})
}
func (s *Server) info(w http.ResponseWriter, r *http.Request) {
	instance, _, err := s.cfg.Auth.List(r.Context())
	if err != nil {
		fail(w, 503, "authorization_unavailable", "authorization store is unavailable")
		return
	}
	doc := map[string]any{"schema": Schema, "state_schema": version.Schema, "version": s.cfg.Version, "instance": instance,
		"operations": []string{"list", "inspect", "watch", "read", "changes", "dirs", "request", "send", "interrupt", "answer", "start", "keys", "jump", "credentials"},
		"keys":       query.KeyNames}
	if tells, known := s.tells(r.Context()); known {
		doc["notify"] = tells
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(doc)
}

// tells reports whether serve's tmux server tells the person of alerts away
// from the terminal (see notify.Tells), read within the request, and known
// whether it could read the options that say so: a serve that reads no tmux
// server, or a read that failed, knows nothing of it. What the command runs
// stays unsaid: it may hold a secret, such as a topic to publish to.
func (s *Server) tells(ctx context.Context) (tells, known bool) {
	if s.cfg.TmuxOptions == nil {
		return false, false
	}
	values, err := s.cfg.TmuxOptions(ctx, notify.Option, notify.AlertOption)
	if err != nil {
		return false, false
	}
	return notify.Tells(values[notify.Option], values[notify.AlertOption]), true
}

// credentials lists the credentials of the instance, as tmag auth list does:
// metadata only, never a token.
func (s *Server) credentials(w http.ResponseWriter, r *http.Request) {
	instance, list, err := s.cfg.Auth.List(r.Context())
	if err != nil {
		fail(w, 503, "authorization_unavailable", "authorization store is unavailable")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"schema": Schema, "instance": instance, "credentials": list})
}

// invite makes the invitation to pair another device, as tmag auth pair
// does, on behalf of the request's credential: the device that redeems it
// is paired by that credential, and revoked with it.
func (s *Server) invite(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Label string `json:"label"`
	}
	if !body(w, r, &in) {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
	defer cancel()
	p, err := s.cfg.Auth.PairAs(ctx, query.OwnerGrant(r.Context()), in.Label)
	if !s.changed(w, err) {
		return
	}
	s.cfg.Log.Printf("credential %s: pair %q", query.OwnerGrant(r.Context()).ID(), in.Label)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"schema": Schema, "pairing": p})
}

// revoke revokes a credential, the request's own included, and those it
// paired, as tmag auth revoke does.
func (s *Server) revoke(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Credential string `json:"credential"`
	}
	if !body(w, r, &in) {
		return
	}
	if in.Credential == "" {
		fail(w, 400, "usage", "credential is required")
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
	defer cancel()
	paired, err := s.cfg.Auth.RevokeAs(ctx, query.OwnerGrant(r.Context()), in.Credential)
	if !s.changed(w, err) {
		return
	}
	s.cfg.Log.Printf("credential %s: revoke %s and %d it paired", query.OwnerGrant(r.Context()).ID(), in.Credential, len(paired))
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"schema": Schema, "revoked": in.Credential, "paired": paired})
}

// changed answers a change to the credentials that failed, and reports
// whether it succeeded. The store checked, under its lock, that the
// request's credential is still admitted.
func (s *Server) changed(w http.ResponseWriter, err error) bool {
	switch {
	case err == nil:
		return true
	case errors.Is(err, auth.ErrUnauthorized):
		unauthorized(w)
	case errors.Is(err, auth.ErrLabel):
		fail(w, 400, "usage", err.Error())
	case errors.Is(err, auth.ErrNoCredential):
		fail(w, 404, "not_found", "no such credential")
	default:
		fail(w, 503, "authorization_unavailable", "authorization store is unavailable")
	}
	return false
}
func (s *Server) relay(w http.ResponseWriter, r *http.Request, args []string, input io.Reader) int {
	ctx, cancel := context.WithTimeout(r.Context(), actTimeout)
	defer cancel()
	var out bytes.Buffer
	code := s.cfg.Run(ctx, args, input, &out, io.Discard)
	if !json.Valid(out.Bytes()) {
		fail(w, 502, "backend", "local command returned no JSON document")
		return code
	}
	status := http.StatusOK
	switch code {
	case 0:
	case 2:
		status = 400
	case 3:
		status = 409
	case 4:
		status = 504
	default:
		status = 422
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(out.Bytes())
	return code
}

// list relays every session and pane, with calls=1 also what each session
// runs and says it works on.
func (s *Server) list(w http.ResponseWriter, r *http.Request) {
	args := []string{"list", "--json"}
	if q := r.URL.Query(); q.Has("calls") {
		if q.Get("calls") != "1" {
			fail(w, 400, "usage", "calls takes 1")
			return
		}
		args = append(args, "--calls")
	}
	s.relay(w, r, args, nil)
}
func (s *Server) inspect(w http.ResponseWriter, r *http.Request) {
	target := r.URL.Query().Get("target")
	if target == "" {
		fail(w, 400, "usage", "target is required")
		return
	}
	s.relay(w, r, []string{"inspect", "--json", "--", target}, nil)
}
func (s *Server) request(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if q.Get("target") == "" || q.Get("request") == "" {
		fail(w, 400, "usage", "target and request are required")
		return
	}
	s.relay(w, r, []string{"request", "--json", "--", q.Get("target"), q.Get("request")}, nil)
}
func (s *Server) read(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	args := []string{"read", "--json"}
	if q.Get("target") == "" {
		fail(w, 400, "usage", "target is required")
		return
	}
	last, lines, turns, turn, before := q.Get("last"), q.Get("lines"), q.Get("turns"), q.Get("turn"), q.Get("before")
	switch {
	case last == "1" && lines == "" && turns == "" && turn == "" && before == "":
		args = append(args, "--last")
	case last == "" && turns == "" && turn == "" && before == "" && count(lines, 2000) > 0:
		args = append(args, "--lines", strconv.Itoa(count(lines, 2000)))
	case last == "" && lines == "" && turn == "" && count(turns, transcript.MaxTurns) > 0:
		args = append(args, "--turns", strconv.Itoa(count(turns, transcript.MaxTurns)))
		if before != "" {
			args = append(args, "--before="+before)
		}
	case last == "" && lines == "" && turns == "" && before == "" && turn != "":
		args = append(args, "--turn="+turn)
	default:
		fail(w, 400, "usage", fmt.Sprintf("read needs last=1, lines=1..2000, turns=1..%d (and a turn's id as before) or a turn", transcript.MaxTurns))
		return
	}
	s.relay(w, r, append(args, "--", q.Get("target")), nil)
}

// changes relays what an agent's directory, or a directory dir names,
// changed, or one file's patch.
func (s *Server) changes(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	target, dir := q.Get("target"), q.Get("dir")
	if (target == "") == (dir == "") {
		fail(w, 400, "usage", "one of target and dir is required")
		return
	}
	args := []string{"changes", "--json"}
	if file := q.Get("file"); file != "" {
		args = append(args, "--file="+file)
	}
	if q.Has("base") {
		args = append(args, "--base="+q.Get("base"))
	}
	if dir != "" {
		s.relay(w, r, append(args, "--dir="+dir), nil)
		return
	}
	s.relay(w, r, append(args, "--", target), nil)
}

// dirs relays where an agent may start, or a directory's subdirectories.
func (s *Server) dirs(w http.ResponseWriter, r *http.Request) {
	args := []string{"dirs", "--json"}
	if dir := r.URL.Query().Get("dir"); dir != "" {
		args = append(args, "--", dir)
	}
	s.relay(w, r, args, nil)
}

// count is the number s names from 1 to most, or 0.
func count(s string, most int) int {
	n, err := strconv.Atoi(s)
	if err != nil || n < 1 || n > most {
		return 0
	}
	return n
}

type action struct {
	Verb     string            `json:"verb"`
	Target   string            `json:"target"`
	Agent    string            `json:"agent,omitempty"`
	Template string            `json:"template,omitempty"`
	Dir      string            `json:"dir,omitempty"`
	Worktree string            `json:"worktree,omitempty"`
	Resume   bool              `json:"resume,omitempty"`
	Text     string            `json:"text,omitempty"`
	Screen   string            `json:"screen,omitempty"`
	Keys     []string          `json:"keys,omitempty"`
	Request  string            `json:"request,omitempty"`
	Decision string            `json:"decision,omitempty"`
	Message  string            `json:"message,omitempty"`
	Answers  map[string]string `json:"answers,omitempty"`
}

func (s *Server) act(w http.ResponseWriter, r *http.Request) {
	var a action
	if !body(w, r, &a) {
		return
	}
	if a.Target == "" && a.Verb != "start" {
		fail(w, 400, "usage", "target is required")
		return
	}
	args := []string{a.Verb, "--json"}
	var input io.Reader
	switch a.Verb {
	case "start":
		name, ok := startName(a)
		if !ok || a.Target != "" || !filepath.IsAbs(a.Dir) {
			fail(w, 400, "usage", "start needs an agent or a template, and an absolute dir")
			return
		}
		args = append(args, "--dir="+a.Dir)
		if a.Worktree != "" {
			args = append(args, "--worktree="+a.Worktree)
		}
		if a.Resume {
			args = append(args, "--resume")
		}
		args = append(args, "--", name)
		if a.Text != "" {
			args = append(args, "-")
			input = strings.NewReader(a.Text)
		}
	case "send":
		args = append(args, "--", a.Target, "-")
		input = strings.NewReader(a.Text)
	case "interrupt", "jump":
		args = append(args, "--", a.Target)
	case "keys":
		if a.Screen == "" {
			fail(w, 400, "usage", "keys needs the screen they answer")
			return
		}
		args = append(args, "--screen="+a.Screen, "--text="+a.Text, "--", a.Target)
		args = append(args, a.Keys...)
	case "answer":
		if a.Request == "" || (a.Decision != "allow" && a.Decision != "deny") {
			fail(w, 400, "usage", "answer needs a request and allow or deny")
			return
		}
		if a.Message != "" {
			args = append(args, "--message="+a.Message)
		}
		if a.Answers != nil {
			b, _ := json.Marshal(a.Answers)
			args = append(args, "--answers="+string(b))
		}
		args = append(args, "--", a.Target, a.Request, a.Decision)
	default:
		fail(w, 400, "usage", "unknown control verb")
		return
	}
	// Admission is after the complete, validated body. A client cannot retain
	// authority by authenticating, stalling its upload, then acting after revoke.
	quick, stop := context.WithTimeout(r.Context(), 5*time.Second)
	err := s.cfg.Auth.Validate(quick, query.OwnerGrant(r.Context()))
	stop()
	if err != nil {
		if errors.Is(err, auth.ErrUnauthorized) {
			unauthorized(w)
		} else {
			fail(w, 503, "authorization_unavailable", "authorization store is unavailable")
		}
		return
	}
	// Once admitted, delivery finishes within its bound even if its client
	// disconnects or revokes its credential. Reads and subscriptions cancel.
	r = r.WithContext(context.WithoutCancel(r.Context()))
	code := s.relay(w, r, args, input)
	s.cfg.Log.Printf("credential %s: %s %q: exit %d", query.OwnerGrant(r.Context()).ID(), a.Verb, a.Target, code)
}

// startName is what a start action starts: one of the agents, or a
// template the person set, by name; never a command.
func startName(a action) (string, bool) {
	switch {
	case a.Agent != "" && a.Template == "":
		return a.Agent, slices.Contains(proc.Agents, a.Agent)
	case a.Template != "" && a.Agent == "":
		return a.Template, !slices.Contains(proc.Agents, a.Template) && !strings.HasPrefix(a.Template, "-")
	}
	return "", false
}

func (s *Server) watch(w http.ResponseWriter, r *http.Request) {
	cursor := r.URL.Query().Get("since")
	if cursor == "" {
		cursor = r.Header.Get("Last-Event-ID")
	}
	var since int64
	if cursor != "" {
		n, err := strconv.ParseInt(cursor, 10, 64)
		if err != nil || n < 0 {
			fail(w, 400, "usage", "since must be a nonnegative sequence number")
			return
		}
		since = n
	}
	ctx := r.Context()
	sub, replay, fresh := s.watches.subscribe(ctx, since)
	defer s.watches.leave(sub)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("X-Accel-Buffering", "no")
	rc := http.NewResponseController(w)
	send := func(frame string) bool {
		_ = rc.SetWriteDeadline(time.Now().Add(5 * time.Second))
		if _, err := io.WriteString(w, frame); err != nil {
			return false
		}
		return rc.Flush() == nil
	}
	if !send(": watching\n\n") {
		return
	}
	// shown is the seq of the last snapshot this subscription sent, which
	// shows the events up to it; -1 before one.
	shown := int64(-1)
	if fresh {
		snap, ok := s.snapshot(ctx)
		if snap.sse != "" && !send(snap.sse) || !ok {
			return
		}
		shown = snap.seq
	}
	for _, f := range replay {
		if !send(f.sse) {
			return
		}
	}
	check := time.NewTicker(time.Second)
	defer check.Stop()
	ping := time.NewTicker(15 * time.Second)
	defer ping.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-check.C:
			// Check the persisted store so revocation from another CLI process also
			// closes existing subscriptions. Authorization-store failures fail closed.
			quick, stop := context.WithTimeout(ctx, 5*time.Second)
			active := s.cfg.Auth.Active(quick, query.OwnerGrant(ctx))
			stop()
			if !active {
				return
			}
		case <-ping.C:
			if !send("event: ping\ndata: 1\n\n") {
				return
			}
		case f, ok := <-sub.frames:
			if !ok {
				return
			}
			switch {
			case f.typ == "event" && f.seq <= shown:
				continue
			case f.typ == "snapshot":
				shown = f.seq
			}
			if !send(f.sse) {
				return
			}
		}
	}
}

// snapshot is every session and pane, as list --json reads them, in the
// snapshot a watch starts with; when they could not be read, ok is false,
// and the frame is the error document a watch would have sent then, if any.
func (s *Server) snapshot(ctx context.Context) (f frame, ok bool) {
	var out bytes.Buffer
	code := s.cfg.Run(ctx, []string{"list", "--json"}, nil, &out, io.Discard)
	doc := bytes.TrimSuffix(out.Bytes(), []byte("\n"))
	if !json.Valid(doc) {
		return frame{}, false
	}
	if code != 0 {
		f, _ = read(doc)
		return f, false
	}
	var list struct {
		Schema   string          `json:"schema"`
		Seq      int64           `json:"seq"`
		Sessions json.RawMessage `json:"sessions"`
		Panes    json.RawMessage `json:"panes"`
	}
	_ = json.Unmarshal(doc, &list)
	f, _ = read(document(map[string]any{"schema": list.Schema, "type": "snapshot", "seq": list.Seq, "sessions": list.Sessions, "panes": list.Panes}))
	return f, true
}
