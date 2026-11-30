package tmux

import "testing"

// A shot's text is what the pane shows without its escapes; its digest tells
// apart screens that differ only in attributes, in where the cursor is or in
// the pane's size.
func TestAShotTellsScreensApartByAttributesCursorAndSize(t *testing.T) {
	const lines = "Allow? \x1b[7mYes\x1b[0m  No\n\x1b]8;;http://x\x07link\x1b]8;;\x07\n"
	plain := shot(lines + "3,0 80,24\n")
	if plain.Text != "Allow? Yes  No\nlink\n" {
		t.Fatalf("text = %q", plain.Text)
	}
	moved := shot("Allow? Yes  \x1b[7mNo\x1b[0m\n\x1b]8;;http://x\x07link\x1b]8;;\x07\n3,0 80,24\n")
	cursor := shot(lines + "4,0 80,24\n")
	resized := shot(lines + "3,0 100,30\n")
	again := shot(lines + "3,0 80,24\n")
	switch {
	case plain.Cursor != "3,0" || plain.Width != 80 || plain.Height != 24 || plain.Ansi == moved.Ansi:
		t.Fatalf("what a reader is shown of a selection, the cursor and the size: %q %q %dx%d", plain.Ansi, plain.Cursor, plain.Width, plain.Height)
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
	}
}
