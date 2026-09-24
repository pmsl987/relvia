package secret

import (
	"errors"

	gokeyring "github.com/zalando/go-keyring"
)

// KeyringStore delegates to the operating-system credential store
// (Windows Credential Manager, macOS Keychain, Linux Secret Service).
// Not unit-tested: it talks to the real OS facility.
type KeyringStore struct {
	service string
}

// NewKeyringStore builds a keyring store under the given service name.
func NewKeyringStore(service string) *KeyringStore {
	return &KeyringStore{service: service}
}

// Set stores a value.
func (store *KeyringStore) Set(key, value string) error {
	return gokeyring.Set(store.service, key, value)
}

// Get retrieves a value.
func (store *KeyringStore) Get(key string) (string, error) {
	value, err := gokeyring.Get(store.service, key)
	if errors.Is(err, gokeyring.ErrNotFound) {
		return "", ErrNotFound
	}
	return value, err
}

// Delete removes a value.
func (store *KeyringStore) Delete(key string) error {
	err := gokeyring.Delete(store.service, key)
	if errors.Is(err, gokeyring.ErrNotFound) {
		return ErrNotFound
	}
	return err
}
