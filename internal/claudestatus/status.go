// Package claudestatus reads the status file Claude Code writes for each of
// its sessions. What no hook reports shows there: a turn the person
// interrupted turns idle, and a permission dialog they answered in the agent
// leaves the session busy or idle; tmag reads only the fields that prove it
// and opens nothing else in the directory.
package claudestatus

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"syscall"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/contextio"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
)

// MaxBytes bounds a status file. Claude Code writes a small JSON object; a
// larger file is not one tmag reads.
const MaxBytes = 64 << 10

// What a status file says of its session, of what tmag reads. Claude Code
// says waiting instead while a dialog of its main agent waits on the person,
// such as a permission dialog; a subagent's dialog shows nowhere in it.
const (
	Idle = "idle" // no turn runs
	Busy = "busy" // a turn runs, and no dialog of the main agent is up
)

// Status is what tmag reads of Claude Code's session status: the session it
// belongs to, the process that wrote it, and when it last changed.
type Status struct {
	SessionID       string `json:"sessionId"`
	Status          string `json:"status"`
	StatusUpdatedAt int64  `json:"statusUpdatedAt"` // epoch milliseconds
	// ProcStart is when the process that wrote the file started, as Claude
	// Code reads its own start: /proc's start time on Linux, and elsewhere
	// ps's lstart in the C locale and UTC, trimmed at its ends, a day below
	// 10 padded as ps pads it.
	ProcStart string `json:"procStart"`
}

// Read opens only path and decodes the status fields tmag reads. The open is
// non-blocking and the opened file must be regular before it is read: a FIFO,
// device or directory named as a status file changes nothing and cannot hold
// a reader past its context. Symlinks are followed, as the file Claude Code
// writes may be reached through one.
func Read(ctx context.Context, path string) (Status, error) {
	if err := ctx.Err(); err != nil {
		return Status{}, err
	}
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK|syscall.O_CLOEXEC, 0)
	if err != nil {
		return Status{}, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return Status{}, err
	}
	if !st.Mode().IsRegular() {
		return Status{}, fmt.Errorf("%s is not a regular file", path)
	}
	data, err := contextio.ReadAtMost(f, MaxBytes)
	if err != nil {
		return Status{}, err
	}
	var s Status
	if err := json.Unmarshal(data, &s); err != nil {
		return Status{}, fmt.Errorf("decode Claude status file: %w", err)
	}
	return s, nil
}

// Says returns what s says of the session sessionID, as it is since a change
// later than after: Idle when its turn is over, Busy when a turn runs; either
// way no dialog of its main agent is up. It returns "" when s says nothing of
// it: it is another session's, it last changed no later than after, or it
// says a dialog waits on the person. What s says proves something only of a
// file the session's process wrote (WrittenBy).
func (s Status) Says(sessionID string, after time.Time) string {
	if sessionID == "" || s.SessionID != sessionID || s.StatusUpdatedAt <= 0 || !time.UnixMilli(s.StatusUpdatedAt).After(after) {
		return ""
	}
	if s.Status == Idle || s.Status == Busy {
		return s.Status
	}
	return ""
}

// WrittenBy reports whether s was written by the process with this pid that
// started at start, as tmag's process table reads it, and that process still
// runs: a file a process left behind proves nothing. On Linux the file names
// the start the table reads; elsewhere it names lstart in the C locale and
// UTC, where the table reads lstart in its reader's locale and time zone, so
// the two are compared as the same instant (proc.StartedAt). What cannot be
// read within ctx proves no writer.
func (s Status) WrittenBy(ctx context.Context, pid int, start string) bool {
	if pid <= 0 || start == "" || s.ProcStart == "" {
		return false
	}
	named := s.ProcStart == start || proc.StartedAt(ctx, pid, s.ProcStart)
	return named && proc.Running(ctx, pid, start) && ctx.Err() == nil
}
