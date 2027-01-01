package adapter

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"math"
	"slices"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// A hook payload is decoded as it is read. What Payload keeps is decoded as
// encoding/json's Unmarshal decodes it; everything else, such as a Stop's
// last assistant message or a tool's input and response, which run to
// megabytes, is checked to be JSON as Unmarshal checks it and passed over
// through a fixed buffer, never held. What decoding holds is the same
// whatever a payload's size.

const (
	// maxDepth is how deeply encoding/json lets values nest, counting the
	// payload's own object.
	maxDepth = 10000
	// maxHeld is how much of a string a field keeps: a byte more than any
	// bound DecodeReader applies looks at, so that dropping, cutting and
	// matching what is held come out as they would for the whole string.
	maxHeld = MaxPath + 1
)

// decoder reads a payload from src, which may hold at most limit bytes.
type decoder struct {
	src   io.Reader
	limit int64
	read  int64 // bytes read from src
	err   error // why src has no more: io.EOF at its end
	// buf[pos:end] is what was read and not decoded yet.
	buf      [16 << 10]byte
	pos, end int
	// held is the start of the string read last that is held, in store.
	held  []byte
	store [maxHeld]byte
	// arrays tells, for each container skip is inside, whether it is an
	// array.
	arrays [maxDepth/64 + 1]uint64
}

// decode reads a payload of at most limit bytes from r: a JSON object, which
// nothing but whitespace may follow.
func decode(r io.Reader, limit int64) (Payload, error) {
	var p Payload
	err := (&decoder{src: r, limit: limit}).payload(func(d *decoder, key []byte) error {
		if s := p.textField(key); s != nil {
			return d.text(s)
		}
		if named(key, "background_tasks") {
			return d.tasks(&p.BackgroundTasks)
		}
		return d.skip(1) // inside the payload
	})
	return p, err
}

// payload reads the payload's object, member reading each member's value,
// and checks that nothing but whitespace follows it.
func (d *decoder) payload(member func(d *decoder, key []byte) error) error {
	if c, err := d.next(); err != nil {
		return err
	} else if c != '{' {
		return d.unexpected("an object")
	}
	if err := d.object(func(key []byte) error { return member(d, key) }); err != nil {
		return err
	}
	if c, err := d.next(); err == nil {
		return fmt.Errorf("invalid character %q after top-level value", c)
	}
	if !errors.Is(d.err, io.EOF) {
		return d.err
	}
	return nil
}

// textField is the string field of p that key names, nil if none.
func (p *Payload) textField(key []byte) *string {
	for _, f := range []struct {
		name  string
		field *string
	}{
		{"hook_event_name", &p.HookEventName},
		{"session_id", &p.SessionID},
		{"cwd", &p.Cwd},
		{"source", &p.Source},
		{"reason", &p.Reason},
		{"stop_reason", &p.StopReason},
		{"mode", &p.Mode},
		{"prompt_id", &p.PromptID},
		{"turn_id", &p.TurnID},
		{"agent_id", &p.AgentID},
		{"tool_name", &p.ToolName},
		{"tool_use_id", &p.ToolUseID},
		{"notification_type", &p.NotificationType},
		{"permission_mode", &p.PermissionMode},
		{"trigger", &p.Trigger},
		{"kind", &p.RequestKind},
		{"error", &p.Error},
		{"transcript_path", &p.TranscriptPath},
		{"inbox", &p.Inbox},
	} {
		if named(key, f.name) {
			return f.field
		}
	}
	return nil
}

// named reports whether key names the field called name, as encoding/json
// matches a key to a field: under Unicode case folding.
func named(key []byte, name string) bool { return bytes.EqualFold(key, []byte(name)) }

// tasks reads background_tasks into *list as encoding/json decodes a slice:
// null clears it, and an array decodes into the tasks an earlier one left,
// past its end too, unless it is empty. Tasks past MaxTasks are checked and
// dropped.
func (d *decoder) tasks(list **[]Task) error {
	c, err := d.next()
	switch {
	case err != nil:
		return err
	case c == 'n':
		*list = nil
		return d.literal("null")
	case c != '[':
		return d.unexpected("an array")
	}
	var s []Task // what an earlier array left, which this one decodes into
	if *list != nil {
		s = **list
	}
	n := 0
	d.pos++
	err = d.list(']', func() error {
		var dropped Task
		t := &dropped
		if n < MaxTasks {
			if n == len(s) {
				s = slices.Grow(s, 1)[:n+1]
			}
			t = &s[n]
		}
		n++
		return d.task(t)
	})
	if n == 0 {
		s = []Task{}
	}
	s = s[:min(n, MaxTasks)]
	*list = &s
	return err
}

// task reads a background task into t, which null leaves as it is.
func (d *decoder) task(t *Task) error {
	c, err := d.next()
	switch {
	case err != nil:
		return err
	case c == 'n':
		return d.literal("null")
	case c != '{':
		return d.unexpected("an object")
	}
	return d.object(func(key []byte) error {
		if named(key, "id") {
			return d.text(&t.ID)
		}
		return d.skip(3) // inside the payload, its tasks and this one
	})
}

// text reads a string into *s, which null leaves as it is.
func (d *decoder) text(s *string) error {
	c, err := d.next()
	switch {
	case err != nil:
		return err
	case c == 'n':
		return d.literal("null")
	case c != '"':
		return d.unexpected("a string")
	}
	if err := d.quoted(true); err != nil {
		return err
	}
	*s = string(d.held)
	return nil
}

// object reads an object, d.pos at its '{': member is called with each key,
// valid until it reads the key's value, which it must.
func (d *decoder) object(member func(key []byte) error) error {
	d.pos++
	return d.list('}', func() error {
		if err := d.key(true); err != nil {
			return err
		}
		return member(d.held)
	})
}

// list reads the members of an object or the elements of an array, after
// its opening bracket and up to end, its closing one: each reads one.
func (d *decoder) list(end byte, each func() error) error {
	c, err := d.next()
	if err != nil {
		return err
	}
	if c != end {
		for {
			if err := each(); err != nil {
				return err
			}
			if c, err = d.next(); err != nil {
				return err
			}
			if c != ',' {
				break
			}
			d.pos++
		}
		if c != end {
			return d.unexpected("',' or '" + string(rune(end)) + "'")
		}
	}
	d.pos++
	return nil
}

// key reads a member's key and the colon after it, holding the key when
// hold.
func (d *decoder) key(hold bool) error {
	if c, err := d.next(); err != nil {
		return err
	} else if c != '"' {
		return d.unexpected("a key")
	}
	if err := d.quoted(hold); err != nil {
		return err
	}
	if c, err := d.next(); err != nil {
		return err
	} else if c != ':' {
		return d.unexpected("':'")
	}
	d.pos++
	return nil
}

// skip passes over a value inside depth containers, checking it as
// encoding/json does, its depth included. It holds nothing of the value but
// whether each container it is inside is an array.
func (d *decoder) skip(depth int) error {
	open := 0 // containers the value opened that are still open
value:
	for {
		c, err := d.next()
		if err != nil {
			return err
		}
		switch c {
		case '{', '[':
			if depth+open >= maxDepth {
				return fmt.Errorf("exceeded max depth %d", maxDepth)
			}
			d.pos++
			d.opened(open, c == '[')
			open++
			if c, err = d.next(); err != nil {
				return err
			}
			if c != '}' && c != ']' {
				if !d.inArray(open - 1) {
					if err := d.key(false); err != nil {
						return err
					}
				}
				continue value
			}
		case '"':
			err = d.quoted(false)
		case 't':
			err = d.literal("true")
		case 'f':
			err = d.literal("false")
		case 'n':
			err = d.literal("null")
		default:
			err = d.number()
		}
		if err != nil {
			return err
		}
		// The value is over: close the containers it ends, up to the next
		// value.
		for ; open > 0; open-- {
			if c, err = d.next(); err != nil {
				return err
			}
			array := d.inArray(open - 1)
			switch {
			case c == ',':
				d.pos++
				if !array {
					if err := d.key(false); err != nil {
						return err
					}
				}
				continue value
			case array && c == ']', !array && c == '}':
				d.pos++
			default:
				return d.unexpected("',' or the end of a container")
			}
		}
		return nil
	}
}

// opened records whether the ith container skip is inside is an array.
func (d *decoder) opened(i int, array bool) {
	if array {
		d.arrays[i/64] |= 1 << (i % 64)
	} else {
		d.arrays[i/64] &^= 1 << (i % 64)
	}
}

// inArray reports whether the ith container skip is inside is an array.
func (d *decoder) inArray(i int) bool { return d.arrays[i/64]&(1<<(i%64)) != 0 }

// quoted reads a string, d.pos at its opening quote, checking it as
// encoding/json does. When hold, held is the start of the string as
// encoding/json decodes it, its first maxHeld bytes: escapes resolved, and a
// lone surrogate's escape and each byte of invalid UTF-8 replaced by U+FFFD.
func (d *decoder) quoted(hold bool) error {
	d.pos++
	d.held = d.store[:0:0]
	if hold {
		d.held = d.store[:0]
	}
	for {
		if d.pos == d.end && !d.more() {
			return d.ended()
		}
		// What needs no look passes at once: ASCII, held as it is, while
		// there is room, and anything once nothing more is held.
		rest := d.buf[d.pos:d.end]
		if room := cap(d.held) - len(d.held); room > 0 {
			n := plain(rest[:min(len(rest), room)], utf8.RuneSelf-1)
			d.held = append(d.held, rest[:n]...)
			d.pos += n
		} else {
			d.pos += plain(rest, 0xff)
		}
		if d.pos == d.end {
			continue
		}
		switch c := d.buf[d.pos]; {
		case c == '"':
			d.pos++
			return nil
		case c == '\\':
			r, err := d.escape()
			if err != nil {
				return err
			}
			d.put(r)
		case c < ' ':
			return fmt.Errorf("invalid character %q in string literal", c)
		default:
			r, n := utf8.DecodeRune(d.ahead(utf8.UTFMax))
			d.pos += n
			d.put(r)
		}
	}
}

// plain is how many bytes at the start of b a string passes over as they
// are: all up to top but quotes, escapes and control characters.
func plain(b []byte, top byte) int {
	for i, c := range b {
		if c < ' ' || c > top || c == '"' || c == '\\' {
			return i
		}
	}
	return len(b)
}

// escape reads an escape sequence, d.pos at its backslash, and returns the
// character it stands for. The escape of a surrogate followed by that of the
// surrogate it pairs with stands for their character, and otherwise for
// U+FFFD, as encoding/json decodes them.
func (d *decoder) escape() (rune, error) {
	b := d.ahead(2)
	if len(b) < 2 {
		return 0, d.ended()
	}
	if i := strings.IndexByte(`"\/bfnrt`, b[1]); i >= 0 {
		d.pos += 2
		return rune("\"\\/\b\f\n\r\t"[i]), nil
	}
	if b[1] != 'u' {
		return 0, fmt.Errorf("invalid escape %q in string literal", b[:2])
	}
	if b = d.ahead(6); len(b) < 6 {
		return 0, d.ended()
	}
	r := hex4(b)
	if r < 0 {
		return 0, fmt.Errorf("invalid escape %q in string literal", b[:6])
	}
	d.pos += 6
	if utf16.IsSurrogate(r) {
		r = utf16.DecodeRune(r, hex4(d.ahead(6)))
		if r != utf8.RuneError {
			d.pos += 6
		}
	}
	return r, nil
}

// hex4 is the UTF-16 code unit a \uXXXX escape at the start of b stands for,
// or -1 if none starts it.
func hex4(b []byte) rune {
	if len(b) < 6 || b[0] != '\\' || b[1] != 'u' {
		return -1
	}
	var r rune
	for _, c := range b[2:6] {
		switch {
		case '0' <= c && c <= '9':
			c -= '0'
		case 'a' <= c && c <= 'f':
			c -= 'a' - 10
		case 'A' <= c && c <= 'F':
			c -= 'A' - 10
		default:
			return -1
		}
		r = r<<4 | rune(c)
	}
	return r
}

// put appends r to what is held of a string, as far as there is room.
func (d *decoder) put(r rune) {
	var b [utf8.UTFMax]byte
	n := utf8.EncodeRune(b[:], r)
	d.held = append(d.held, b[:min(n, cap(d.held)-len(d.held))]...)
}

// integer reads a number into *n as encoding/json decodes one into an int:
// null leaves it as it is, and a number an int cannot hold exactly, with a
// fraction or an exponent too, fails.
func (d *decoder) integer(n *int) error {
	c, err := d.next()
	switch {
	case err != nil:
		return err
	case c == 'n':
		return d.literal("null")
	case c != '-' && (c < '0' || '9' < c):
		return d.unexpected("a number")
	}
	neg := d.optional('-')
	var v uint64
	exact := true
	if !d.optional('0') {
		digits := 0
		for c, ok := d.peek(); ok && '0' <= c && c <= '9'; c, ok = d.peek() {
			d.pos++
			digits++
			if v > (math.MaxUint64-9)/10 {
				exact = false
			} else {
				v = v*10 + uint64(c-'0')
			}
		}
		if digits == 0 {
			return d.unexpected("a value")
		}
	}
	limit := uint64(math.MaxInt)
	if neg {
		limit++
	}
	if c, ok := d.peek(); ok && (c == '.' || c == 'e' || c == 'E') || !exact || v > limit {
		return errors.New("json: cannot unmarshal number into Go value of type int")
	}
	switch {
	case !neg:
		*n = int(v)
	case v > 0:
		*n = -int(v-1) - 1
	default:
		*n = 0
	}
	return nil
}

// literal reads word, d.pos at its first byte.
func (d *decoder) literal(word string) error {
	for i := range len(word) {
		if !d.optional(word[i]) {
			return d.unexpected("literal " + word)
		}
	}
	return nil
}

// number reads a number, d.pos at its first byte, as JSON's grammar has it.
func (d *decoder) number() error {
	d.optional('-')
	if !d.optional('0') && d.digits() == 0 {
		return d.unexpected("a value")
	}
	if d.optional('.') && d.digits() == 0 {
		return d.unexpected("a digit")
	}
	if d.optional('e') || d.optional('E') {
		if !d.optional('+') {
			d.optional('-')
		}
		if d.digits() == 0 {
			return d.unexpected("a digit")
		}
	}
	return nil
}

// digits reads the digits that come next and returns how many there were.
func (d *decoder) digits() int {
	n := 0
	for c, ok := d.peek(); ok && '0' <= c && c <= '9'; c, ok = d.peek() {
		d.pos++
		n++
	}
	return n
}

// optional reads c if it comes next.
func (d *decoder) optional(c byte) bool {
	if next, ok := d.peek(); ok && next == c {
		d.pos++
		return true
	}
	return false
}

// next passes over whitespace and returns the byte after it, unread.
func (d *decoder) next() (byte, error) {
	for {
		c, ok := d.peek()
		if !ok {
			return 0, d.ended()
		}
		if c != ' ' && c != '\t' && c != '\n' && c != '\r' {
			return c, nil
		}
		d.pos++
	}
}

// peek returns the next byte, unread; false when the payload has no more.
func (d *decoder) peek() (byte, bool) {
	if d.pos == d.end && !d.more() {
		return 0, false
	}
	return d.buf[d.pos], true
}

// ahead returns what is buffered and not decoded yet, at least n bytes
// unless the payload has fewer left.
func (d *decoder) ahead(n int) []byte {
	for d.end-d.pos < n && d.more() {
	}
	return d.buf[d.pos:d.end]
}

// more reads more of the payload into the buffer, after the bytes it holds
// that are not decoded yet, which are never more than ahead asks for; false
// when there is no more, d.err saying why.
func (d *decoder) more() bool {
	if d.err != nil {
		return false
	}
	d.end = copy(d.buf[:], d.buf[d.pos:d.end])
	d.pos = 0
	for {
		n, err := d.src.Read(d.buf[d.end:])
		if d.read += int64(n); d.read > d.limit {
			d.err = fmt.Errorf("input exceeds %d bytes", d.limit)
			return false
		}
		d.end += n
		if err != nil {
			d.err = err // reported once what this read returned is decoded
		}
		if n > 0 || d.err != nil {
			return n > 0
		}
	}
}

// ended is the error of a payload that stops before its object ends:
// io.ErrUnexpectedEOF at its end, or whatever stopped it.
func (d *decoder) ended() error {
	if errors.Is(d.err, io.EOF) {
		return io.ErrUnexpectedEOF
	}
	return d.err
}

// unexpected is the error of the byte at d.pos, or the payload's end, where
// want should be.
func (d *decoder) unexpected(want string) error {
	c, ok := d.peek()
	if !ok {
		return d.ended()
	}
	return fmt.Errorf("invalid character %q looking for %s", c, want)
}
