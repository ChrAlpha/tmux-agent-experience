package auth

import (
	"context"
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
	if _, err = store.Revoke(ctx, a.ID, false, Grant{}); err != nil {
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
	p, err := s.Pair(ctx, "phone", time.Hour, Grant{})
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
	p, err := s.Pair(ctx, "pending", 0, Grant{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Revoke(ctx, "", true, Grant{}); err != nil {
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

// A credential pairs a device on its own account: revoking it revokes what
// it paired, and what that paired, and its open invitation, and a
// credential revoked or expired pairs and revokes nothing more.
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
	pair := func(label string, by Grant) Issued {
		t.Helper()
		p, err := s.Pair(ctx, label, 0, by)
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
	phone := pair("phone", grant(desk))
	tablet := pair("tablet", grant(phone))
	laptop := pair("laptop", Grant{})
	if phone.PairedBy != desk.ID || tablet.PairedBy != phone.ID || laptop.PairedBy != "" {
		t.Fatalf("paired by %q, %q, %q", phone.PairedBy, tablet.PairedBy, laptop.PairedBy)
	}
	open, err := s.Pair(ctx, "watch", 0, grant(tablet))
	if err != nil {
		t.Fatal(err)
	}
	paired, err := s.Revoke(ctx, desk.ID, false, Grant{})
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
	if _, err := s.Pair(ctx, "again", 0, Grant{id: phone.ID}); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("a revoked credential paired: %v", err)
	}
	if _, err := s.Revoke(ctx, laptop.ID, false, Grant{id: phone.ID}); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("a revoked credential revoked: %v", err)
	}
	if _, err := s.Revoke(ctx, "0123456789abcdef", false, Grant{}); !errors.Is(err, ErrNoCredential) {
		t.Fatalf("revoked no credential: %v", err)
	}

	brief, err := s.Issue(ctx, "brief", 50*time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	p, err := s.Pair(ctx, "later", 0, grant(brief))
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(60 * time.Millisecond)
	if _, err := s.Redeem(ctx, p.Code); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("an invitation of an expired credential redeemed: %v", err)
	}
}
