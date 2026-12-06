//go:build !linux && !darwin

package fswatch

import (
	"context"
	"errors"
)

// kernel has no watch here: a Watcher polls, and Exit stays silent.
type kernel struct{}

func watch([]string) (*kernel, error) { return nil, errors.ErrUnsupported }

func (*kernel) run(chan<- struct{}) {}

func (*kernel) interrupt() {}

func (*kernel) close() {}

func exit(context.Context, int, chan<- struct{}) {}
