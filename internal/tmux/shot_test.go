package tmux

import "testing"

// A shot's text is what the pane shows without its escapes; its digest tells
// apart screens that differ only in attributes, in where the cursor is or in
// the pane's size, and not screens whose title alone differs, which an agent
// animates as it works.
func TestAShotTellsScreensApartByAttributesCursorAndSize(t *testing.T) {
	const lines = "Allow? \x1b[7mYes\x1b[0m  No\n\x1b]8;;http://x\x07link\x1b]8;;\x07\n"
	const about = "/home/me/proj\t\u2733 Refactor the parser\n"
	plain := shot(lines + "3,0 80,24\n" + about)
	if plain.Text != "Allow? Yes  No\nlink\n" {
		t.Fatalf("text = %q", plain.Text)
	}
	moved := shot("Allow? Yes  \x1b[7mNo\x1b[0m\n\x1b]8;;http://x\x07link\x1b]8;;\x07\n3,0 80,24\n" + about)
	cursor := shot(lines + "4,0 80,24\n" + about)
	resized := shot(lines + "3,0 100,30\n" + about)
	again := shot(lines + "3,0 80,24\n" + about)
	spun := shot(lines + "3,0 80,24\n/home/me/proj\t\u25d0 Refactor the parser\n")
	untitled := shot(lines + "3,0 80,24\n/home/me/proj\t\n")
	switch {
	case plain.Cursor != "3,0" || plain.Width != 80 || plain.Height != 24 || plain.Ansi == moved.Ansi:
		t.Fatalf("what a reader is shown of a selection, the cursor and the size: %q %q %dx%d", plain.Ansi, plain.Cursor, plain.Width, plain.Height)
	case plain.Path != "/home/me/proj" || plain.Title != "\u2733 Refactor the parser" || untitled.Title != "" || untitled.Path != "/home/me/proj":
		t.Fatalf("directory and title: %q %q, untitled %q %q", plain.Path, plain.Title, untitled.Path, untitled.Title)
	case moved.Text != plain.Text:
		t.Fatalf("moved text = %q", moved.Text)
	case moved.Digest == plain.Digest:
		t.Fatal("a moved selection reads as the same screen")
	case cursor.Digest == plain.Digest:
		t.Fatal("a moved cursor reads as the same screen")
	case resized.Text != plain.Text || resized.Cursor != "3,0" || resized.Width != 100 || resized.Height != 30:
		t.Fatalf("resized: %q %q %dx%d", resized.Text, resized.Cursor, resized.Width, resized.Height)
	case resized.Digest == plain.Digest:
		t.Fatal("a resized pane reads as the same screen")
	case again.Digest != plain.Digest || len(plain.Digest) != 64:
		t.Fatalf("the same screen twice: %s %s", plain.Digest, again.Digest)
	case spun.Digest != plain.Digest || untitled.Digest != plain.Digest || spun.Text != plain.Text:
		t.Fatal("a title that changed reads as another screen")
	}
}
