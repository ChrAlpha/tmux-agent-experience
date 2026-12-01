// Package helper runs one owned helper process group within its caller's budget.
package helper

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"sync"
	"syscall"
	"time"
)

// Drain is reserved inside a deadline for a killed group to be reaped and
// its pipes to close.
const Drain = 50 * time.Millisecond

// Cmd configures an exec command run in a process group of its own, whose
// pipes Run owns.
type Cmd struct {
	*exec.Cmd
	ctx    context.Context // the caller's: a pipe still held when it ends is cut
	group  context.Context // Drain shorter: the group is killed when it ends
	cancel context.CancelFunc
}

// Command creates an isolated process group. The caller runs it with Run or
// Output, each of which kills the group when it returns, after a successful
// exit too, and releases the command's shortened deadline.
func Command(ctx context.Context, name string, args ...string) *Cmd {
	group, cancel := ctx, context.CancelFunc(func() {})
	if deadline, ok := ctx.Deadline(); ok {
		group, cancel = context.WithDeadline(ctx, deadline.Add(-Drain))
	}
	c := &Cmd{Cmd: exec.CommandContext(group, name, args...), ctx: ctx, group: group, cancel: cancel}
	c.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	c.Cancel = c.kill
	// Run gives exec only files, so exec copies nothing: WaitDelay kills a
	// command that left its group, out of Cancel's reach, Drain later.
	c.WaitDelay = Drain
	return c
}

// kill kills the command's process group.
func (c *Cmd) kill() error {
	err := syscall.Kill(-c.Process.Pid, syscall.SIGKILL)
	if errors.Is(err, syscall.ESRCH) {
		return os.ErrProcessDone
	}
	return err
}

// Output runs the command and returns what it wrote to stdout.
func (c *Cmd) Output() ([]byte, error) {
	var out bytes.Buffer
	c.Stdout = &out
	err := c.Run()
	return out.Bytes(), err
}

// Run runs the command until it exited and every process holding one of its
// pipes closed it. It succeeds when the command exits 0 and each pipe is
// copied to its end, and fails with the error of the shortened deadline or
// of the caller's context once either ended. The group is killed Drain
// before the caller's deadline, after the command's exit too, and when Run
// returns, unless no process of it was left at the exit; a pipe still held
// at the caller's deadline, by a process that left the group, is cut there.
func (c *Cmd) Run() error {
	defer c.cancel()
	var p pipes
	err := p.own(c.Cmd)
	if err == nil {
		defer context.AfterFunc(c.ctx, p.cut)()
		err = c.Start()
	}
	p.closeTheirs()
	if err == nil {
		err = c.Wait()
		// Cancel kills the group while the command runs, these after its
		// exit, if a process of it is left now: an empty group cannot be
		// joined again, so a group of its id later is another's. One that
		// empties later is still killed by its id, which the kernel could
		// have given out again meanwhile, though only after going round the
		// other pids.
		if !errors.Is(syscall.Kill(-c.Process.Pid, 0), syscall.ESRCH) {
			defer func() { _ = c.kill() }()
			defer context.AfterFunc(c.group, func() { _ = c.kill() })()
		}
	}
	copied := p.wait()
	// A context ends those derived from it in no fixed order: the caller's
	// may have ended, and its cut a copy, before the group's context did.
	return cmp.Or(c.group.Err(), c.ctx.Err(), err, copied)
}

// pipes are the pipes Run gives a command for its stdin, stdout and stderr
// that are no files, and the copies through them. Each copy closes Run's
// end of its pipe when it ends.
type pipes struct {
	ours, theirs []*os.File
	copies       sync.WaitGroup
	mu           sync.Mutex
	err          error // the first a copy failed with
}

// own gives each of cmd's stdout, stderr and stdin that is no file a pipe,
// stdout and stderr one when they are one writer, as exec does, and starts
// copying through them.
func (p *pipes) own(cmd *exec.Cmd) error {
	stdout := cmd.Stdout
	if piped(stdout) {
		f, err := p.from(stdout)
		if err != nil {
			return err
		}
		cmd.Stdout = f
	}
	if piped(cmd.Stderr) {
		if same(cmd.Stderr, stdout) {
			cmd.Stderr = cmd.Stdout
		} else {
			f, err := p.from(cmd.Stderr)
			if err != nil {
				return err
			}
			cmd.Stderr = f
		}
	}
	if piped(cmd.Stdin) {
		f, err := p.to(cmd.Stdin)
		if err != nil {
			return err
		}
		cmd.Stdin = f
	}
	return nil
}

// from returns the end of a pipe the command writes to, whose other end is
// copied to w. A command still writing once the copy ended, as when w
// failed, fails to write.
func (p *pipes) from(w io.Writer) (*os.File, error) {
	r, theirs, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	p.ours, p.theirs = append(p.ours, r), append(p.theirs, theirs)
	p.copies.Go(func() {
		_, err := io.Copy(w, r)
		p.fail(cmp.Or(err, r.Close()))
	})
	return theirs, nil
}

// to returns the end of a pipe the command reads from, to whose other end r
// is copied before it is closed. A command that exits without reading it
// all read what it wanted.
func (p *pipes) to(r io.Reader) (*os.File, error) {
	theirs, w, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	p.ours, p.theirs = append(p.ours, w), append(p.theirs, theirs)
	p.copies.Go(func() {
		_, err := io.Copy(w, r)
		if errors.Is(err, syscall.EPIPE) {
			err = nil
		}
		p.fail(cmp.Or(err, w.Close()))
	})
	return theirs, nil
}

// fail records the first error a copy failed with.
func (p *pipes) fail(err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.err = cmp.Or(p.err, err)
}

// cut ends the copies still running.
func (p *pipes) cut() {
	for _, f := range p.ours {
		_ = f.SetDeadline(time.Unix(1, 0))
	}
}

// closeTheirs closes the command's ends once it holds them, or failed to
// start: a pipe then ends when the last process holding it closes it.
func (p *pipes) closeTheirs() {
	for _, f := range p.theirs {
		_ = f.Close()
	}
}

// wait waits for the copies to end, and returns the first error of one.
func (p *pipes) wait() error {
	p.copies.Wait()
	return p.err
}

// piped reports whether a command's stdin, stdout or stderr needs a pipe:
// it is set, and no file the command can be given itself.
func piped(v any) bool {
	_, file := v.(*os.File)
	return v != nil && !file
}

// same reports whether two writers are one, as exec decides it: two values
// of a type that cannot be compared are not.
func same(a, b io.Writer) (ok bool) {
	defer func() { _ = recover() }()
	return a == b
}
