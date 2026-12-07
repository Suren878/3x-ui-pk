package model

import "time"

// PanelPasskey represents an active panel identity or a pending enrolment.
type PanelPasskey struct {
	ID           string     `gorm:"primaryKey;size:43"`
	Name         string     `gorm:"not null;size:100"`
	TokenHash    *string    `gorm:"uniqueIndex;size:64"`
	ExpiresAt    *time.Time `gorm:"index"`
	CredentialID *string    `gorm:"uniqueIndex;size:64"`
	Credential   []byte
	Version      int64 `gorm:"not null;default:0"`
}

// PanelPasskeyChallenge is a short-lived, single-use WebAuthn ceremony.
type PanelPasskeyChallenge struct {
	ID        string    `gorm:"primaryKey;size:43"`
	Binding   string    `gorm:"not null;index;size:64"`
	Purpose   string    `gorm:"not null;size:16"`
	UserID    string    `gorm:"size:43"`
	TokenHash string    `gorm:"size:64"`
	Data      []byte    `gorm:"not null"`
	ExpiresAt time.Time `gorm:"not null;index"`
}
