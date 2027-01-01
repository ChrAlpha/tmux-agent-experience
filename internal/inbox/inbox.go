// Package inbox hands a message to an agent through the socket the agent
// itself serves for messages: Claude Code's cross-session inbox, or the
// extension framing tmag's extensions in Pi and oh-my-pi and declared agents
// serve. tmag writes the message and keeps none of it.
//
// A connection proves its peer: the process at the other end (SO_PEERCRED,
// LOCAL_PEERPID on macOS) must be the process that named the socket, still
// running as it did. Only the extension's answer says whether it took
// anything. Claude Code answers nothing on the connection: tmag closes its
// write half, and the EOF Claude Code returns once it read the frame shows
// the inbox took it, and nothing more.
package inbox

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/adapter"
	"github.com/ChrAlpha/tmux-agent-experience/internal/answer"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
	"github.com/ChrAlpha/tmux-agent-experience/internal/transcript"
)

// ErrNotTaken reports an agent that answered it took nothing: the message
// may be sent again.
var ErrNotTaken = errors.New("the agent took nothing")

// Refusal reports an agent that refused a request, for a session it no
// longer serves, one with no turn, or an interrupt it does not serve.
// Nothing was delivered.
type Refusal struct {
	Reason string
	Detail string
}

func (e *Refusal) Error() string {
	if e.Detail != "" {
		return e.Detail
	}
	return e.Reason
}

// Conn is one connection to an agent's inbox socket.
type Conn struct {
	conn *net.UnixConn
	// PeerPID is the process that serves the socket.
	PeerPID int
}

// Dial connects to the inbox socket at path and learns which process serves
// it.
func Dial(ctx context.Context, path string) (*Conn, error) {
	var d net.Dialer
	raw, err := d.DialContext(ctx, "unix", path)
	if err != nil {
		return nil, err
	}
	conn, ok := raw.(*net.UnixConn)
	if !ok {
		raw.Close()
		return nil, fmt.Errorf("%s is not a Unix socket", path)
	}
	pid, err := proc.PeerPID(conn)
	if err != nil {
		conn.Close()
		return nil, fmt.Errorf("who serves %s: %w", path, err)
	}
	return &Conn{conn: conn, PeerPID: pid}, nil
}

// Close ends the connection.
func (c *Conn) Close() error { return c.conn.Close() }

// Serves reports whether the connection reaches the process an inbox
// records: the peer is that process, and it still runs as it did. A socket
// another process was given the path of, or a pid the kernel reused, is no
// proof.
func (c *Conn) Serves(ctx context.Context, in session.Inbox) bool {
	return in.PID > 0 && in.Start != "" && c.PeerPID == in.PID && proc.Running(ctx, in.PID, in.Start)
}

// ClaudeMessage is one message for Claude Code's cross-session inbox: who
// sends it, the permission class tmag can attest for the sender, the receiver
// session it is for, and the text.
type ClaudeMessage struct {
	Name    string
	Mode    string // bypass or prompting, "" when tmag attests none
	Session string
	Text    string
}

// Claude writes m as one message line on Claude Code's cross-session inbox,
// under an envelope naming the sender, closes the write half and waits for
// Claude Code to close its side. Claude Code answers nothing on this
// connection: its EOF once it sees tmag's proves the inbox read the frame, and
// nothing more.
func (c *Conn) Claude(ctx context.Context, m ClaudeMessage) error {
	return c.within(ctx, func() error {
		line, err := claudeLine(m)
		if err != nil {
			return err
		}
		if err := c.write(ctx, line); err != nil {
			return err
		}
		if err := c.conn.CloseWrite(); err != nil {
			return err
		}
		_ = c.conn.SetReadDeadline(deadline(ctx))
		_, err = io.Copy(io.Discard, c.conn)
		return err
	})
}

// claudeLine is the one line Claude Code's inbox takes: a user message for
// the receiver session whose content is the canonical envelope naming the
// sender and the class tmag attests, then the text. The auth line its docs
// describe is optional and tmag sends none. Attributes keep Claude Code's
// builder order; from-mode goes after from-name.
func claudeLine(msg ClaudeMessage) ([]byte, error) {
	attrs := ` from-name="` + cleanName(msg.Name) + `"`
	if mode := cleanMode(msg.Mode); mode != "" {
		attrs += ` from-mode="` + mode + `"`
	}
	m := struct {
		Type    string `json:"type"`
		Message struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"message"`
		SessionID string `json:"session_id,omitempty"`
	}{Type: "user", SessionID: msg.Session}
	m.Message.Role = "user"
	m.Message.Content = `<cross-session-message` + attrs + `>` + "\n" + msg.Text + "\n</cross-session-message>"
	// Claude Code's own builder writes the tags as they are, not as JSON's
	// HTML escapes.
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(m); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// cleanMode keeps a class Claude Code's envelope accepts: bypass or
// prompting, nothing else.
func cleanMode(mode string) string {
	switch mode {
	case adapter.PermissionBypass, adapter.PermissionPrompting:
		return mode
	}
	return ""
}

// cleanName removes what Claude Code's own builder removes from a sender's
// name: double quotes, angle brackets, CR and LF. Entities and backslashes
// would corrupt it, and & is left as it is.
func cleanName(name string) string {
	return strings.Map(func(r rune) rune {
		switch r {
		case '"', '<', '>', '\r', '\n':
			return -1
		}
		return r
	}, name)
}

// Extension writes text as one message request for session to tmag's
// extension in Pi or oh-my-pi and reads its answer. The extension answers
// after it handed the text to the session it still serves, or refuses a
// session it no longer serves, or says it took nothing.
func (c *Conn) Extension(ctx context.Context, text, session string, agentAuthored bool) error {
	var attribution string
	if agentAuthored {
		attribution = "agent"
	}
	return c.extension(ctx, struct {
		Send        string `json:"send"`
		Session     string `json:"session"`
		Attribution string `json:"attribution,omitempty"`
	}{Send: text, Session: session, Attribution: attribution})
}

// Interrupt asks tmag's extension in Pi or oh-my-pi to stop session's turn
// and reads its answer. The extension refuses a session it no longer serves,
// an idle session, or an agent that serves no interrupt.
func (c *Conn) Interrupt(ctx context.Context, session string) error {
	return c.extension(ctx, struct {
		Interrupt bool   `json:"interrupt"`
		Session   string `json:"session"`
	}{Interrupt: true, Session: session})
}

// Bounds of an extension's answer: an acknowledgement is a short line, a
// dialog request carries its title, message and options, and a declared
// agent's turns, which are its own, no longer than a transcript's line tmag
// reads.
const (
	maxAnswer  = 64 << 10
	maxRequest = 1 << 20
	maxTurns   = 64 << 20
)

// reply is what an extension answers on its socket: whether it carried the
// request out, and with turns or a dialog request, what was asked for.
type reply struct {
	OK      *bool             `json:"ok"`
	Refused string            `json:"refused"`
	Error   string            `json:"error"`
	Turns   []transcript.Turn `json:"turns"`
	Tool    string            `json:"tool"`
	Input   json.RawMessage   `json:"input"`
}

// Show asks tmag's extension in Pi what its open dialog request asks: the
// dialog kind as tool and its fields as input. The extension refuses a
// session or request it no longer serves, or an agent that serves no dialog
// answers. tmag relays the reply and keeps none of it.
func (c *Conn) Show(ctx context.Context, session, request string) (answer.Asked, error) {
	r, err := c.exchange(ctx, struct {
		Session string `json:"session"`
		Request string `json:"request"`
	}{Session: session, Request: request}, maxRequest)
	if err != nil {
		return answer.Asked{}, err
	}
	if r.Tool == "" {
		return answer.Asked{}, errors.New("the extension answered no tool")
	}
	return answer.Asked{Tool: r.Tool, Input: r.Input}, nil
}

// Answer hands decision for request to tmag's extension in Pi and reads its
// reply. The extension refuses a session or request it no longer serves, an
// invalid decision, or an agent that serves no dialog answers.
func (c *Conn) Answer(ctx context.Context, session, request string, decision answer.Decision) error {
	return c.extension(ctx, struct {
		Session  string          `json:"session"`
		Request  string          `json:"request"`
		Decision answer.Decision `json:"decision"`
	}{Session: session, Request: request, Decision: decision})
}

// Turns asks a declared agent's inbox for session's last n turns, oldest
// first, as the agent holds them: the prompts each was given and the reply
// that ended it, the last one possibly running. The agent refuses a session
// it no longer serves. tmag prints them and keeps nothing.
func (c *Conn) Turns(ctx context.Context, session string, n int) ([]transcript.Turn, error) {
	r, err := c.exchange(ctx, struct {
		Turns   int    `json:"turns"`
		Session string `json:"session"`
	}{Turns: n, Session: session}, maxTurns)
	if err != nil {
		return nil, err
	}
	if len(r.Turns) > n {
		r.Turns = r.Turns[len(r.Turns)-n:]
	}
	return r.Turns, nil
}

// extension writes request as one line and reads the extension's
// acknowledgement, with the framing every request shares.
func (c *Conn) extension(ctx context.Context, request any) error {
	_, err := c.exchange(ctx, request, maxAnswer)
	return err
}

// exchange writes request as one line and reads the answer, of at most limit
// bytes: one line, or what came before the extension closed.
func (c *Conn) exchange(ctx context.Context, request any, limit int64) (reply, error) {
	if err := ctx.Err(); err != nil {
		return reply{}, err
	}
	var r reply
	err := c.within(ctx, func() error {
		line, err := json.Marshal(request)
		if err != nil {
			return err
		}
		if err := c.write(ctx, append(line, '\n')); err != nil {
			return err
		}
		_ = c.conn.SetReadDeadline(deadline(ctx))
		if err := json.NewDecoder(io.LimitReader(c.conn, limit)).Decode(&r); err != nil {
			return fmt.Errorf("the extension answered nothing: %w", err)
		}
		switch {
		case r.OK == nil:
			return errors.New("the extension answered no ok")
		case !*r.OK:
			if r.Refused != "" {
				return &Refusal{Reason: r.Refused, Detail: r.Error}
			}
			if r.Error == "" {
				return ErrNotTaken
			}
			return fmt.Errorf("%w: %s", ErrNotTaken, r.Error)
		}
		return nil
	})
	return r, err
}

// within runs one exchange, ending its I/O when ctx ends: a canceled send
// does not wait for its deadline.
func (c *Conn) within(ctx context.Context, fn func() error) error {
	stop := context.AfterFunc(ctx, func() { _ = c.conn.SetDeadline(time.Unix(1, 0)) })
	defer stop()
	return fn()
}

// write sends line within ctx.
func (c *Conn) write(ctx context.Context, line []byte) error {
	_ = c.conn.SetWriteDeadline(deadline(ctx))
	_, err := c.conn.Write(line)
	return err
}

// deadline is ctx's deadline, or the zero time for none.
func deadline(ctx context.Context) time.Time {
	at, _ := ctx.Deadline()
	return at
}
