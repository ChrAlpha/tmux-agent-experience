package auth

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestCredentialsPersistAndRevokeIndependently(t *testing.T) {
	ctx := context.Background()
	store := Store{Dir: t.TempDir()}
	a, err := store.Issue(ctx, "desktop", 0)
	if err != nil {
		t.Fatal(err)
	}
	b, err := store.Issue(ctx, "script", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(store.Dir, "credentials.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), a.Token) || strings.Contains(string(data), b.Token) {
		t.Fatal("stored a bearer secret")
	}
	info, _ := os.Stat(filepath.Join(store.Dir, "credentials.json"))
	if info.Mode().Perm() != 0600 {
		t.Fatal("authorization database permissions")
	}
	reopened := Store{Dir: store.Dir}
	g, err := reopened.Authenticate(ctx, a.Token)
	if err != nil || g.ID() != a.ID {
		t.Fatal("credential did not survive reopening")
	}
	instance, list, err := reopened.List(ctx)
	if err != nil || instance == "" || len(list) != 2 {
		t.Fatal("missing instance or credentials")
	}
	if _, err = store.Revoke(ctx, a.ID, false); err != nil {
		t.Fatal(err)
	}
	if reopened.Active(ctx, g) {
		t.Fatal("revoked grant remains active")
	}
	if _, err = reopened.Authenticate(ctx, a.Token); !errors.Is(err, ErrUnauthorized) {
		t.Fatal("revoked token admitted")
	}
	if _, err = reopened.Authenticate(ctx, b.Token); err != nil {
		t.Fatal("revoking another client revoked this one")
	}
	if _, err = (Store{Dir: t.TempDir()}).Authenticate(ctx, b.Token); !errors.Is(err, ErrUnauthorized) {
		t.Fatal("credential crosses instances")
	}
	if _, err = store.Authenticate(ctx, b.Token[:len(b.Token)-1]+"z"); !errors.Is(err, ErrUnauthorized) {
		t.Fatal("forged token admitted")
	}
}
func TestPairingIsSingleUseAcrossProcesses(t *testing.T) {
	ctx := context.Background()
	s := Store{Dir: t.TempDir()}
	p, err := s.Pair(ctx, "phone", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(filepath.Join(s.Dir, "credentials.json"))
	if strings.Contains(string(data), p.Code) {
		t.Fatal("stored pairing secret")
	}
	var wg sync.WaitGroup
	outcomes := make(chan error, 8)
	for range 8 {
		wg.Add(1)
		go func() { defer wg.Done(); _, err := (Store{Dir: s.Dir}).Redeem(ctx, p.Code); outcomes <- err }()
	}
	wg.Wait()
	close(outcomes)
	successes := 0
	for err := range outcomes {
		if err == nil {
			successes++
		} else if !errors.Is(err, ErrUnauthorized) {
			t.Fatal(err)
		}
	}
	if successes != 1 {
		t.Fatalf("one invitation issued %d credentials", successes)
	}
	_, list, _ := s.List(ctx)
	if len(list) != 1 || list[0].Expires == nil {
		t.Fatal("pairing lost the credential lifetime")
	}
}
func TestExpiryAndRevokeAll(t *testing.T) {
	ctx := context.Background()
	s := Store{Dir: t.TempDir()}
	c, err := s.Issue(ctx, "expired", time.Nanosecond)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Authenticate(ctx, c.Token); !errors.Is(err, ErrUnauthorized) {
		t.Fatal("expired credential admitted")
	}
	p, err := s.Pair(ctx, "pending", 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Revoke(ctx, "", true); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Redeem(ctx, p.Code); !errors.Is(err, ErrUnauthorized) {
		t.Fatal("revoke all left an invitation active")
	}
}
func TestAuthorizationDirectoryIsIndependentOfRealm(t *testing.T) {
	t.Setenv("TMAG_AUTH_DIR", "")
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	before := DefaultDir()
	t.Setenv("TMAG_STATE_DIR", t.TempDir())
	if DefaultDir() != before {
		t.Fatal("session directory changed authorization scope")
	}
	override := t.TempDir()
	t.Setenv("TMAG_AUTH_DIR", override)
	if DefaultDir() != override {
		t.Fatal("explicit instance directory ignored")
	}
}

// A store of version 1, as tmag wrote it before, holds no pairing: its
// credentials authenticate as they are, and the next write makes it version 2.
func TestReadsAStoreOfVersionOne(t *testing.T) {
	ctx := context.Background()
	s := Store{Dir: t.TempDir()}
	desk, err := s.Issue(ctx, "desk", 0)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(s.Dir, "credentials.json")
	read := func() map[string]any {
		t.Helper()
		var d map[string]any
		b, _ := os.ReadFile(path)
		if err := json.Unmarshal(b, &d); err != nil {
			t.Fatal(err)
		}
		return d
	}
	d := read()
	if d["version"] != 2.0 {
		t.Fatalf("a store is written as version %v", d["version"])
	}
	d["version"] = 1
	b, _ := json.Marshal(d)
	if err := os.WriteFile(path, b, 0600); err != nil {
		t.Fatal(err)
	}
	if g, err := s.Authenticate(ctx, desk.Token); err != nil || g.ID() != desk.ID {
		t.Fatalf("a credential of a store of version 1: %v", err)
	}
	if _, err := s.Issue(ctx, "phone", 0); err != nil {
		t.Fatal(err)
	}
	if v := read()["version"]; v != 2.0 {
		t.Fatalf("a store of version 1 is written again as version %v", v)
	}
}

// A credential pairs a device on its own account: revoking it revokes what
// it paired, and what that paired, and its open invitation; what it pairs
// lives no longer than it does; and a credential revoked or expired pairs
// and revokes nothing more.
func TestRevokingRevokesWhatItPaired(t *testing.T) {
	ctx := context.Background()
	s := Store{Dir: t.TempDir()}
	grant := func(c Issued) Grant {
		t.Helper()
		g, err := s.Authenticate(ctx, c.Token)
		if err != nil {
			t.Fatal(err)
		}
		return g
	}
	redeem := func(p Invitation, err error) Issued {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		c, err := s.Redeem(ctx, p.Code)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	desk, err := s.Issue(ctx, "desk", 0)
	if err != nil {
		t.Fatal(err)
	}
	invited, err := s.PairAs(ctx, grant(desk), "phone")
	if err != nil {
		t.Fatal(err)
	}
	phone := redeem(invited, nil)
	tablet := redeem(s.PairAs(ctx, grant(phone), "tablet"))
	laptop := redeem(s.Pair(ctx, "laptop", 0))
	if phone.PairedBy != desk.ID || tablet.PairedBy != phone.ID || laptop.PairedBy != "" {
		t.Fatalf("paired by %q, %q, %q", phone.PairedBy, tablet.PairedBy, laptop.PairedBy)
	}
	open, err := s.PairAs(ctx, grant(tablet), "watch")
	if err != nil {
		t.Fatal(err)
	}
	paired, err := s.Revoke(ctx, desk.ID, false)
	if err != nil || !slices.Equal(paired, []string{phone.ID, tablet.ID}) {
		t.Fatalf("revoked with desk: %v, %v", paired, err)
	}
	_, list, _ := s.List(ctx)
	if len(list) != 1 || list[0].ID != laptop.ID {
		t.Fatalf("left %+v", list)
	}
	if _, err := s.Redeem(ctx, open.Code); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("an invitation of a revoked credential redeemed: %v", err)
	}
	for _, g := range []Grant{{id: phone.ID}, {}} {
		if _, err := s.PairAs(ctx, g, "again"); !errors.Is(err, ErrUnauthorized) {
			t.Fatalf("%q paired: %v", g.id, err)
		}
		if _, err := s.RevokeAs(ctx, g, laptop.ID); !errors.Is(err, ErrUnauthorized) {
			t.Fatalf("%q revoked: %v", g.id, err)
		}
	}
	if _, err := s.RevokeAs(ctx, grant(laptop), "0123456789abcdef"); !errors.Is(err, ErrNoCredential) {
		t.Fatalf("revoked no credential: %v", err)
	}
	if paired, err := s.RevokeAs(ctx, grant(laptop), laptop.ID); err != nil || paired == nil || len(paired) != 0 {
		t.Fatalf("revoked itself: %#v, %v", paired, err)
	}

	brief, err := s.Issue(ctx, "brief", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if c := redeem(s.PairAs(ctx, grant(brief), "borrowed")); c.Expires == nil || !c.Expires.Equal(*brief.Expires) {
		t.Fatalf("paired by a credential of an hour, one expires %v", c.Expires)
	}
	brief, err = s.Issue(ctx, "briefer", 50*time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	p, err := s.PairAs(ctx, grant(brief), "later")
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(60 * time.Millisecond)
	if _, err := s.Redeem(ctx, p.Code); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("an invitation of an expired credential redeemed: %v", err)
	}
}
