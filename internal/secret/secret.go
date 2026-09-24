// Package secret stores database credentials: the OS keyring on the
// desktop form, a master-passphrase-encrypted file on the server form.
// The interface is the only thing other layers see.
package secret

import "errors"

// ErrNotFound is returned when a key has no stored value.
var ErrNotFound = errors.New("secret: not found")

// Store persists secret values keyed by connection ID.
type Store interface {
	Set(key, value string) error
	Get(key string) (string, error)
	Delete(key string) error
}
