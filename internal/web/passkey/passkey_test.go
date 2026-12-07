package passkey

import (
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/go-webauthn/webauthn/webauthn"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/dbtest"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
)

func TestPasskeySetupURLRotatesUntilOwnerRegisters(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XUI_DB_FOLDER", dir)
	dbtest.InitDB(t, dir+"/x-ui.db")
	db := database.GetDB()
	svc, err := New("https://panel.example.com:8443", "/secret/")
	if err != nil {
		t.Fatal(err)
	}
	prepare := func() string {
		t.Helper()
		pending, err := svc.PrepareSetup(db)
		if err != nil || !pending {
			t.Fatalf("PrepareSetup = %t, %v", pending, err)
		}
		info, err := os.Stat(setupPath())
		if err != nil || info.Mode().Perm() != 0600 {
			t.Fatalf("setup file permissions: %v, %v", info, err)
		}
		link, err := os.ReadFile(setupPath())
		if err != nil {
			t.Fatal(err)
		}
		const prefix = "https://panel.example.com:8443/secret/passkeys/enroll#"
		token, ok := strings.CutPrefix(strings.TrimSpace(string(link)), prefix)
		if !ok || len(token) != 43 {
			t.Fatal("incorrect setup URL")
		}
		return digest(token)
	}
	old, current := prepare(), prepare()
	now := time.Now().UTC()
	credential := &webauthn.Credential{ID: []byte("owner-key")}
	if err := activate(db, OwnerID, old, credential, now); !errors.Is(err, errUnavailable) {
		t.Fatalf("using previous setup link: %v", err)
	}
	if err := activate(db, OwnerID, current, credential, now); err != nil {
		t.Fatal(err)
	}
	if pending, err := svc.PrepareSetup(db); pending || err != nil {
		t.Fatalf("PrepareSetup after enrolment = %t, %v", pending, err)
	}
	if _, err := os.Stat(setupPath()); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("setup file still exists: %v", err)
	}
}

func TestPasskeyInviteExpiresAndCanOnlyBeUsedOnce(t *testing.T) {
	dbtest.InitDB(t, t.TempDir()+"/x-ui.db")
	db, now := database.GetDB(), time.Now().UTC()
	accepted, token, err := newInvite(db, "First", model.PanelRoleManager, now)
	if err != nil {
		t.Fatal(err)
	}
	if accepted.TokenHash == nil || *accepted.TokenHash == token || accepted.ExpiresAt.Sub(now) != time.Hour {
		t.Fatal("invitation must be hashed and expire in one hour")
	}
	credential := &webauthn.Credential{ID: []byte("member-key")}
	if err := activate(db, accepted.ID, digest(token), credential, now.Add(59*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if err := activate(db, accepted.ID, digest(token), credential, now); !errors.Is(err, errUnavailable) {
		t.Fatalf("reusing an invitation: %v", err)
	}
	expired, token, err := newInvite(db, "Second", model.PanelRoleManager, now)
	if err != nil {
		t.Fatal(err)
	}
	deadline := now.Add(time.Hour)
	if err := activate(db, expired.ID, digest(token), credential, deadline); !errors.Is(err, errUnavailable) {
		t.Fatalf("using an expired invitation: %v", err)
	}
	if err := Cleanup(db, deadline); err != nil {
		t.Fatal(err)
	}
	var accounts []model.PanelPasskey
	if err := db.Find(&accounts).Error; err != nil {
		t.Fatal(err)
	}
	if len(accounts) != 1 || accounts[0].ID != accepted.ID || accounts[0].CredentialID == nil || accounts[0].TokenHash != nil {
		t.Fatalf("unexpected accounts after cleanup: %d", len(accounts))
	}
}

func TestPasskeyChallengeIsBoundAndSingleUse(t *testing.T) {
	dbtest.InitDB(t, t.TempDir()+"/x-ui.db")
	db, now := database.GetDB(), time.Now().UTC()
	data := &webauthn.SessionData{Challenge: "test-challenge"}
	id, err := storeChallenge(db, data, "browser-1", "login", "", "", now)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := takeChallenge(db, id, "browser-2", "login", now); !errors.Is(err, errUnavailable) {
		t.Fatalf("different session could use the challenge: %v", err)
	}
	if _, _, err := takeChallenge(db, id, "browser-1", "register", now); !errors.Is(err, errUnavailable) {
		t.Fatalf("different ceremony could use the challenge: %v", err)
	}
	if _, got, err := takeChallenge(db, id, "browser-1", "login", now); err != nil || got.Challenge != data.Challenge {
		t.Fatalf("takeChallenge = %q, %v", got.Challenge, err)
	}
	if _, _, err := takeChallenge(db, id, "browser-1", "login", now); !errors.Is(err, errUnavailable) {
		t.Fatalf("replaying the challenge: %v", err)
	}
}
