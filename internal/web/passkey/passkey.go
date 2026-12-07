// Package passkey manages WebAuthn identities for the panel.
package passkey

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"golang.org/x/time/rate"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/mhsanaei/3x-ui/v3/internal/config"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
)

const (
	OwnerID                 = model.PanelPasskeyOwnerID
	inviteLifetime          = time.Hour
	challengeLifetime       = 5 * time.Minute
	maxChallengesPerBrowser = 12
)

var errUnavailable = errors.New("passkey request is no longer available")

type Service struct {
	webAuthn   *webauthn.WebAuthn
	origin     string
	basePath   string
	ceremonies *rate.Limiter
}

func New(origin, basePath string) (*Service, error) {
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Path != "" ||
		u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.String() != origin ||
		u.Hostname() == "" || u.Host != strings.ToLower(u.Host) || net.ParseIP(u.Hostname()) != nil ||
		strings.HasSuffix(u.Hostname(), ".") || u.Port() == "443" {
		return nil, errors.New("XUI_PASSKEY_ORIGIN must be the public HTTPS origin with a DNS name, without a path or default port")
	}
	wa, err := webauthn.New(&webauthn.Config{
		RPDisplayName: "3x-ui",
		RPID:          u.Hostname(),
		RPOrigins:     []string{origin},
		AuthenticatorSelection: protocol.AuthenticatorSelection{
			UserVerification: protocol.VerificationRequired,
		},
	})
	if err != nil {
		return nil, err
	}
	return &Service{webAuthn: wa, origin: origin, basePath: basePath, ceremonies: rate.NewLimiter(15, 30)}, nil
}

func (s *Service) enrollmentURL(token string) string {
	return s.origin + s.basePath + "passkeys/enroll#" + token
}

func setupPath() string {
	return filepath.Join(config.GetDBFolderPath(), "passkey-setup.url")
}

// PrepareSetup writes the one-time setup URL to a local 0600 file until the
// owner enrols. Restarting before enrolment replaces the previous URL.
func (s *Service) PrepareSetup(db *gorm.DB) (bool, error) {
	token := randomID()
	hash := digest(token)
	owner := model.PanelPasskey{ID: OwnerID, Name: "Owner", Role: model.PanelRoleOwner, TokenHash: &hash}
	result := db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "id"}},
		DoUpdates: clause.AssignmentColumns([]string{"token_hash"}),
		Where:     clause.Where{Exprs: []clause.Expression{clause.Eq{Column: "credential_id", Value: nil}}},
	}).Create(&owner)
	if result.Error != nil {
		return false, result.Error
	}
	if result.RowsAffected == 0 {
		return false, removeSetupFile()
	}

	if err := os.MkdirAll(filepath.Dir(setupPath()), 0700); err != nil {
		return false, err
	}
	file, err := os.CreateTemp(filepath.Dir(setupPath()), ".passkey-setup-*")
	if err != nil {
		return false, err
	}
	defer os.Remove(file.Name())
	_, writeErr := fmt.Fprintln(file, s.enrollmentURL(token))
	if err := errors.Join(writeErr, file.Close()); err != nil {
		return false, err
	}
	return true, os.Rename(file.Name(), setupPath())
}

func removeSetupFile() error {
	err := os.Remove(setupPath())
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func randomID() string {
	var value [32]byte
	rand.Read(value[:])
	return base64.RawURLEncoding.EncodeToString(value[:])
}

func digest(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

type identity struct {
	model.PanelPasskey
	credentials []webauthn.Credential
}

func (u *identity) WebAuthnID() []byte                         { return []byte(u.ID) }
func (u *identity) WebAuthnName() string                       { return u.Name }
func (u *identity) WebAuthnDisplayName() string                { return u.Name }
func (u *identity) WebAuthnCredentials() []webauthn.Credential { return u.credentials }

func newInvite(db *gorm.DB, name string, role model.PanelRole, now time.Time) (model.PanelPasskey, string, error) {
	token := randomID()
	hash := digest(token)
	expires := now.Add(inviteLifetime)
	user := model.PanelPasskey{ID: randomID(), Name: name, Role: role, TokenHash: &hash, ExpiresAt: &expires}
	return user, token, db.Create(&user).Error
}

func pendingUser(db *gorm.DB, hash string, now time.Time) *gorm.DB {
	return db.Where("token_hash = ? AND credential_id IS NULL AND (expires_at IS NULL OR expires_at > ?)", hash, now)
}

func activate(db *gorm.DB, id, hash string, credential *webauthn.Credential, now time.Time) error {
	data, err := json.Marshal(credential)
	if err != nil {
		return err
	}
	result := pendingUser(db, hash, now).Model(&model.PanelPasskey{}).Where("id = ?", id).Updates(map[string]any{
		"credential_id": digest(string(credential.ID)), "credential": data, "token_hash": nil, "expires_at": nil,
	})
	return requireOne(result)
}

func requireOne(result *gorm.DB) error {
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return errUnavailable
	}
	return nil
}

func storeChallenge(db *gorm.DB, data *webauthn.SessionData, binding, purpose, userID, hash string, now time.Time) (string, error) {
	var count int64
	if err := db.Model(&model.PanelPasskeyChallenge{}).Where("binding = ? AND expires_at > ?", binding, now).Count(&count).Error; err != nil {
		return "", err
	}
	if count >= maxChallengesPerBrowser {
		return "", errUnavailable
	}
	encoded, err := json.Marshal(data)
	if err != nil {
		return "", err
	}
	row := model.PanelPasskeyChallenge{
		ID: randomID(), Binding: binding, Purpose: purpose, UserID: userID, TokenHash: hash,
		Data: encoded, ExpiresAt: now.Add(challengeLifetime),
	}
	return row.ID, db.Create(&row).Error
}

func takeChallenge(db *gorm.DB, id, binding, purpose string, now time.Time) (model.PanelPasskeyChallenge, webauthn.SessionData, error) {
	var row model.PanelPasskeyChallenge
	var data webauthn.SessionData
	result := db.Clauses(clause.Returning{}).
		Where("id = ? AND binding = ? AND purpose = ? AND expires_at > ?", id, binding, purpose, now).Delete(&row)
	if err := requireOne(result); err != nil {
		return row, data, err
	}
	return row, data, json.Unmarshal(row.Data, &data)
}

func Cleanup(db *gorm.DB, now time.Time) error {
	invitations := db.Where("credential_id IS NULL AND expires_at <= ?", now).Delete(&model.PanelPasskey{})
	challenges := db.Where("expires_at <= ?", now).Delete(&model.PanelPasskeyChallenge{})
	return errors.Join(invitations.Error, challenges.Error)
}
