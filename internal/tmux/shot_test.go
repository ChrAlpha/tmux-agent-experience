package tmux

import "testing"

// A shot's text is what the pane shows without its escapes; its digest tells
// apart screens that differ only in attributes, in where the cursor is or in
// the pane's size, and not screens whose title alone differs, which an agent
// animates as it works.
func TestAShotTellsScreensApartByAttributesCursorAndSize(t *testing.T) {
	const lines = "Allow? \x1b[7mYes\x1b[0m  No\n\x1b]8;;http://x\x07link\x1b]8;;\x07\n"
	const about = "/home/me/proj\t\u2733 Refactor the parser\n"
	plain := shot(lines+"3,0 80,24\n"+about, nil)
	if plain.Text != "Allow? Yes  No\nlink\n" {
		t.Fatalf("text = %q", plain.Text)
	}
	moved := shot("Allow? Yes  \x1b[7mNo\x1b[0m\n\x1b]8;;http://x\x07link\x1b]8;;\x07\n3,0 80,24\n"+about, nil)
	cursor := shot(lines+"4,0 80,24\n"+about, nil)
	resized := shot(lines+"3,0 100,30\n"+about, nil)
	again := shot(lines+"3,0 80,24\n"+about, nil)
	spun := shot(lines+"3,0 80,24\n/home/me/proj\t\u25d0 Refactor the parser\n", nil)
	untitled := shot(lines+"3,0 80,24\n/home/me/proj\t\n", nil)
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

// While an animation runs, a hidden cursor moves as it is drawn. The
// person still reads what was captured, including where the cursor is.
func TestShotOfAnAnimation(t *testing.T) {
	still := func(string) string { return "clock" }
	read := func(tick, geometry string) Shot {
		return shot(tick+"\n"+geometry+"\n/w\n", still)
	}
	a := read("1s", "4,2 80,24 0")
	b := read("2s", "9,3 80,24 0")
	if a.Digest != b.Digest || b.Text != "2s\n" || b.Ansi != "2s\n" || b.Cursor != "9,3" {
		t.Fatalf("a clock tick: %+v then %+v", a, b)
	}
	visible := read("1s", "4,2 80,24 1")
	if a.Digest == visible.Digest || visible.Digest == read("1s", "9,3 80,24 1").Digest ||
		a.Digest == read("1s", "4,2 81,24 0").Digest {
		t.Fatal("the clock hid a visible cursor or a resize")
	}
	if shot("same\n4,2 80,24 0\n/w\n", nil).Digest == shot("same\n9,3 80,24 0\n/w\n", nil).Digest {
		t.Fatal("a cursor move outside an animation went unnoticed")
	}
}
