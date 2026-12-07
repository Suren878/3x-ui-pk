package passkey

import (
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"

	"github.com/mhsanaei/3x-ui/v3/internal/config"
)

// SessionKey keeps the passkey session signing key out of downloadable database backups.
func SessionKey() ([]byte, error) {
	const keySize = 32
	path := filepath.Join(config.GetDBFolderPath(), "passkey-session.key")
	key, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			return nil, err
		}
		temp, createErr := os.CreateTemp(filepath.Dir(path), ".passkey-session-*")
		if createErr != nil {
			return nil, createErr
		}
		defer os.Remove(temp.Name())
		key = make([]byte, keySize)
		rand.Read(key)
		_, writeErr := temp.Write(key)
		if err := errors.Join(writeErr, temp.Close()); err != nil {
			return nil, err
		}
		if err := os.Link(temp.Name(), path); err != nil && !errors.Is(err, os.ErrExist) {
			return nil, err
		}
		key, err = os.ReadFile(path)
	}
	if err != nil {
		return nil, err
	}
	if len(key) != keySize {
		return nil, errors.New("invalid passkey session signing key size")
	}
	return key, nil
}
