package query

import (
	"strings"
	"testing"
	"unicode/utf8"
)

// A title says what the agent works on in its own words: its first line,
// past the pictographs agents draw their state with and with its own
// punctuation, and nothing for tmux's own title or for an agent's before it
// has a task.
func TestTitleKeepsWhatTheAgentSaysItWorksOn(t *testing.T) {
	const dir, host = "/home/me/proj", "box.example.com"
	for raw, want := range map[string]string{
		// Claude Code: ✳ and its name before any task, then the title it
		// gives the session; ◐ and ◑ while it works.
		"✳ Claude Code":         "",
		"✳ Refactor the parser": "Refactor the parser",
		"◐ Refactor the parser": "Refactor the parser",
		"◑ Refactor the parser": "Refactor the parser",
		// Codex: its title items, the name of its project alone until its
		// thread has a name, a spinner's frame first while it works, its
		// mark while it waits for the person, and the thread-id item tmag
		// attaches its panes by when the person turned it on.
		"proj":                                "",
		"⠋ proj":                              "",
		"⠴ Please refactor the parser | proj": "Please refactor the parser",
		"[ ! ] Action Required | proj":        "[ ! ] Action Required",
		"⠋ Refactor parser | proj | 01a22a7c-f828-7ac3-b496-efa7c...": "Refactor parser",
		"⠋ Refactor parser | api | proj":                              "Refactor parser | api",
		// Pi: π, then its session's name and its directory's, or its
		// directory's alone.
		"π - Refactor auth module - proj": "Refactor auth module",
		"π - [WIP] parser - proj":         "[WIP] parser",
		"π - Fix a - b - proj":            "Fix a - b",
		"π - proj":                        "",
		"π":                               "",
		// oh-my-pi: π and its state, idle, working (a spinner's frame, or a
		// colon where the frame stays still) or asking, then the session's
		// title, or its directory's before it has one.
		"π > Refactor the parser": "Refactor the parser",
		"π ⠋ Refactor the parser": "Refactor the parser",
		"π : Refactor the parser": "Refactor the parser",
		"π ! Refactor the parser": "Refactor the parser",
		"π > proj":                "",
		"π ⠹ proj":                "",
		"π >":                     "",
		// tmux's own title is the host's name.
		"box.example.com": "",
		"box":             "",
		// The title's own π, punctuation and signs are its words.
		"π calculation bug":  "π calculation bug",
		"πr² of a circle":    "πr² of a circle",
		"[WIP] parser":       "[WIP] parser",
		"#12 fix the parser": "#12 fix the parser",
		"(draft) Refactor":   "(draft) Refactor",
		`"Fix" the parser`:   `"Fix" the parser`,
		"-1 offset bug":      "-1 offset bug",
		".env cleanup":       ".env cleanup",
		"~/src/proj fails":   "~/src/proj fails",
		"`make test` fails":  "`make test` fails",
		"$PATH is lost":      "$PATH is lost",
		"¿Qué falla?":        "¿Qué falla?",
		"【重构】登录模块":           "【重构】登录模块",
		"½ done":             "½ done",
		"≥ 2 retries":        "≥ 2 retries",
		"€5 refund":          "€5 refund",
		"proj tests fail":    "proj tests fail",
		"Fix proj - docs":    "Fix proj - docs",
		// Its first line, past pictographs and spaces, emoji whole.
		"Fix the tests\nand the docs":     "Fix the tests",
		"Fix the tests\u2028and the docs": "Fix the tests",
		"\u2028Fix the tests":             "",
		"  ★ 🚀 Deploy the site  ":         "Deploy the site",
		"\u26a0\ufe0f Deploy the site":    "Deploy the site",
		"\U0001f44d\U0001f3fd Ship it":    "Ship it",
		"\u00a0\u200b Ship it":            "Ship it",
		"2 tests fail":                    "2 tests fail",
		"⠋ 调查 the parser":                 "调查 the parser",
		"":                                "",
		"⠋ ":                              "",
		"Claude Code plugins":             "Claude Code plugins",
	} {
		if got := title(raw, dir, host); got != want {
			t.Errorf("title(%q) = %q, want %q", raw, got, want)
		}
	}

	// Codex names its project by the top of its repository, or the folder
	// its .codex is in, any directory above the pane's, and cuts a long
	// name; those count as where it runs too.
	for _, c := range []struct{ raw, dir, want string }{
		{"repo", "/home/me/repo/internal/sub", ""},
		{"⠋ Split the store | repo", "/home/me/repo/internal/sub", "Split the store"},
		{"a-project-directory-n...", "/home/me/a-project-directory-named-long", ""},
		{"Split the store | a-project-directory-n...", "/home/me/a-project-directory-named-long/cmd", "Split the store"},
		{"a-project-directory-named-long", "/home/me/a-project-directory-named-long", ""},
		{"a-project-directory-n...", "/home/me/a-project-directory-n", "a-project-directory-n..."},
		{"me", "/home/me/proj", ""},
		{"Refactor the parser", "", "Refactor the parser"},
		{"proj", "", "proj"},
	} {
		if got := title(c.raw, c.dir, host); got != c.want {
			t.Errorf("title(%q) in %s = %q, want %q", c.raw, c.dir, got, c.want)
		}
	}

	exact := strings.Repeat("a", maxTitle)
	if got := title(exact, dir, host); got != exact {
		t.Errorf("a title of %d bytes: %q", maxTitle, got)
	}
	// A long title is cut at a character's boundary, and its ellipsis
	// follows a word, within the bound.
	for _, long := range []string{"⠋ " + strings.Repeat("调查", 40), strings.Repeat("abcd ", 40)} {
		got := title(long, dir, host)
		cut, ok := strings.CutSuffix(got, "…")
		if len(got) > maxTitle || !utf8.ValidString(got) || !ok || strings.HasSuffix(cut, " ") || !strings.HasPrefix(strings.TrimLeft(long, "⠋ "), cut) {
			t.Errorf("title(%q) = %q, %d bytes", long, got, len(got))
		}
	}
}
