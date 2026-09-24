package secret

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"golang.org/x/crypto/scrypt"
)

// MasterPasswordStore keeps all secrets in one AES-GCM encrypted file.
// The key is derived from a passphrase with scrypt; the salt is stored
// in the file, so the file self-verifies: a wrong passphrase fails
// authentication on load instead of returning garbage.
//
// File layout: salt(32) | nonce(12) | ciphertext(JSON map). Saves are
// atomic (temp file + rename) so a crash mid-write cannot destroy the
// previous contents.
type MasterPasswordStore struct {
	mutex sync.Mutex
	path  string
	salt  []byte
	key   []byte
}

const (
	saltLength  = 32
	nonceLength = 12
	scryptN     = 1 << 15
	scryptR     = 8
	scryptP     = 1
	keyLength   = 32
)

// OpenMasterPassword opens (initializing if absent) the encrypted
// secret file at path with the given passphrase.
func OpenMasterPassword(path, passphrase string) (*MasterPasswordStore, error) {
	salt, fileExists, err := readSalt(path)
	if err != nil {
		return nil, err
	}
	if !fileExists {
		salt = make([]byte, saltLength)
		if _, err := rand.Read(salt); err != nil {
			return nil, fmt.Errorf("secret: generate salt: %w", err)
		}
	}

	key, err := scrypt.Key([]byte(passphrase), salt, scryptN, scryptR, scryptP, keyLength)
	if err != nil {
		return nil, fmt.Errorf("secret: derive key: %w", err)
	}
	store := &MasterPasswordStore{path: path, salt: salt, key: key}

	if fileExists {
		// Loading verifies the passphrase against the stored ciphertext.
		if _, err := store.load(); err != nil {
			return nil, err
		}
		return store, nil
	}
	if err := store.save(map[string]string{}); err != nil {
		return nil, err
	}
	return store, nil
}

// Set stores a value.
func (store *MasterPasswordStore) Set(key, value string) error {
	store.mutex.Lock()
	defer store.mutex.Unlock()

	entries, err := store.load()
	if err != nil {
		return err
	}
	entries[key] = value
	return store.save(entries)
}

// Get retrieves a value.
func (store *MasterPasswordStore) Get(key string) (string, error) {
	store.mutex.Lock()
	defer store.mutex.Unlock()

	entries, err := store.load()
	if err != nil {
		return "", err
	}
	value, ok := entries[key]
	if !ok {
		return "", ErrNotFound
	}
	return value, nil
}

// Delete removes a value.
func (store *MasterPasswordStore) Delete(key string) error {
	store.mutex.Lock()
	defer store.mutex.Unlock()

	entries, err := store.load()
	if err != nil {
		return err
	}
	if _, ok := entries[key]; !ok {
		return ErrNotFound
	}
	delete(entries, key)
	return store.save(entries)
}

// load decrypts and decodes the file contents.
func (store *MasterPasswordStore) load() (map[string]string, error) {
	data, err := os.ReadFile(store.path)
	if err != nil {
		return nil, fmt.Errorf("secret: read file: %w", err)
	}
	header := saltLength + nonceLength
	if len(data) < header {
		return nil, fmt.Errorf("secret: file too short")
	}
	nonce := data[saltLength:header]
	plaintext, err := decrypt(store.key, nonce, data[header:])
	if err != nil {
		return nil, fmt.Errorf("secret: wrong passphrase or corrupted file")
	}
	entries := make(map[string]string)
	if err := json.Unmarshal(plaintext, &entries); err != nil {
		return nil, fmt.Errorf("secret: decode entries: %w", err)
	}
	return entries, nil
}

// save encrypts the entries with a fresh nonce and atomically replaces
// the file: write to a temp sibling, then rename over the target.
func (store *MasterPasswordStore) save(entries map[string]string) error {
	plaintext, err := json.Marshal(entries)
	if err != nil {
		return fmt.Errorf("secret: encode entries: %w", err)
	}
	nonce := make([]byte, nonceLength)
	if _, err := rand.Read(nonce); err != nil {
		return fmt.Errorf("secret: generate nonce: %w", err)
	}
	ciphertext, err := encrypt(store.key, nonce, plaintext)
	if err != nil {
		return err
	}

	if err := os.MkdirAll(filepath.Dir(store.path), 0o700); err != nil {
		return fmt.Errorf("secret: create directory: %w", err)
	}
	content := make([]byte, 0, saltLength+nonceLength+len(ciphertext))
	content = append(content, store.salt...)
	content = append(content, nonce...)
	content = append(content, ciphertext...)

	tempPath := store.path + ".tmp"
	if err := os.WriteFile(tempPath, content, 0o600); err != nil {
		return fmt.Errorf("secret: write temp file: %w", err)
	}
	if err := os.Rename(tempPath, store.path); err != nil {
		_ = os.Remove(tempPath) // cleanup path: the rename error is what matters
		return fmt.Errorf("secret: replace file: %w", err)
	}
	return nil
}

// readSalt returns the salt from an existing file, or fileExists=false
// when the file is absent.
func readSalt(path string) (salt []byte, fileExists bool, err error) {
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, fmt.Errorf("secret: read file: %w", err)
	}
	if len(data) < saltLength {
		return nil, false, fmt.Errorf("secret: file too short")
	}
	return data[:saltLength], true, nil
}

func encrypt(key, nonce, plaintext []byte) ([]byte, error) {
	gcm, err := newGCM(key)
	if err != nil {
		return nil, err
	}
	return gcm.Seal(nil, nonce, plaintext, nil), nil
}

func decrypt(key, nonce, ciphertext []byte) ([]byte, error) {
	gcm, err := newGCM(key)
	if err != nil {
		return nil, err
	}
	return gcm.Open(nil, nonce, ciphertext, nil)
}

func newGCM(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("secret: init cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("secret: init gcm: %w", err)
	}
	return gcm, nil
}
