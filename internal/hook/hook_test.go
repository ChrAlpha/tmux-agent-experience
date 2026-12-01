package hook

import (
	"slices"
	"testing"

	"github.com/ChrAlpha/tmux-agent-experience/internal/notify"
)

// Alert raises only kinds notify knows, which @tmag-alert names and info's
// notify counts.
func TestAlert(t *testing.T) {
	for _, c := range []struct{ prev, next, want string }{
		{"working", "blocked", "blocked"},
		{"", "blocked", "blocked"},
		{"blocked", "blocked", ""},
		{"working", "idle", "finished"},
		{"blocked", "working", ""},
		{"idle", "idle", ""},
		{"", "idle", ""},
	} {
		got := Alert(c.prev, c.next)
		if got != c.want {
			t.Errorf("Alert(%q, %q) = %q, want %q", c.prev, c.next, got, c.want)
		}
		if got != "" && !slices.Contains(notify.Kinds, got) {
			t.Errorf("Alert(%q, %q) = %q, which is not one of notify.Kinds", c.prev, c.next, got)
		}
	}
}
