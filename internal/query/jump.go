package query

import (
	"context"
	"fmt"

	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/tmux"
)

// ErrNoClient reports a tmux server no client is attached to: no terminal
// shows the person a pane of it.
var ErrNoClient = fmt.Errorf("%w: no tmux client is attached", ErrNotFound)

// Jumped is the pane a jump showed, and the client that shows it.
type Jumped struct {
	Pane   Pane   `json:"pane"`
	Client string `json:"client"`
}

// Jump shows the person the pane target names, or the one that shows the
// session it names, as attachments prove it: it switches client to it, or,
// when client is "", the client of the pane's server the person used last.
// It moves the person's terminal, which no agent may, and changes no
// session, so it logs nothing.
func Jump(ctx context.Context, log *eventlog.Log, target, client string) (Jumped, error) {
	v, caller, err := prepare(ctx, log)
	if err != nil {
		return Jumped{}, err
	}
	if caller.By != nil {
		return Jumped{}, &RefusedError{RefuseAgent, "jump moves the person's terminal, which is theirs to move"}
	}
	t, err := Resolve(ctx, v, target)
	if err != nil {
		return Jumped{}, err
	}
	p := Pane{}
	if t.Pane != nil {
		p = *t.Pane
	} else if p, err = paneOf(*t.Session, nil, v); err != nil {
		return Jumped{}, err
	}
	srv := tmux.Server{Socket: p.Server}
	if client == "" {
		last, ok, err := srv.LastClient(ctx)
		switch {
		case err != nil:
			return Jumped{}, err
		case !ok:
			return Jumped{}, fmt.Errorf("%w to the tmux server of %s", ErrNoClient, p.Target)
		}
		client = last
	}
	if err := srv.SwitchTo(ctx, client, p.ID); err != nil {
		return Jumped{}, err
	}
	return Jumped{Pane: p, Client: client}, nil
}
