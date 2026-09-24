package secret

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

func TestMasterPasswordRoundtrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "secrets.bin")

	store, err := OpenMasterPassword(path, "correct horse battery staple")
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if err := store.Set("conn-1", "s3cret"); err != nil {
		t.Fatalf("set: %v", err)
	}

	// Reopening with the same passphrase must see the value.
	reopened, err := OpenMasterPassword(path, "correct horse battery staple")
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	value, err := reopened.Get("conn-1")
	if err != nil || value != "s3cret" {
		t.Fatalf("get after reopen: %q, %v", value, err)
	}

	if err := reopened.Delete("conn-1"); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if _, err := reopened.Get("conn-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound, got %v", err)
	}
}

func TestMasterPasswordWrongPassphrase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "secrets.bin")

	store, err := OpenMasterPassword(path, "right")
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if err := store.Set("conn-1", "s3cret"); err != nil {
		t.Fatalf("set: %v", err)
	}

	if _, err := OpenMasterPassword(path, "wrong"); err == nil {
		t.Fatal("wrong passphrase must fail authentication")
	}
}

// Saves are atomic: no temp file may linger after a successful write.
func TestMasterPasswordAtomicSave(t *testing.T) {
	path := filepath.Join(t.TempDir(), "secrets.bin")

	store, err := OpenMasterPassword(path, "pass")
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if err := store.Set("conn-1", "s3cret"); err != nil {
		t.Fatalf("set: %v", err)
	}
	if _, err := os.Stat(path + ".tmp"); !os.IsNotExist(err) {
		t.Fatalf("temp file lingered after save")
	}
}

// Concurrent writers must not lose each other's entries.
func TestMasterPasswordConcurrentSet(t *testing.T) {
	path := filepath.Join(t.TempDir(), "secrets.bin")

	store, err := OpenMasterPassword(path, "pass")
	if err != nil {
		t.Fatalf("open: %v", err)
	}

	const writers = 8
	var wg sync.WaitGroup
	for i := 0; i < writers; i++ {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			_ = store.Set(fmt.Sprintf("conn-%d", index), "value")
		}(i)
	}
	wg.Wait()

	reopened, err := OpenMasterPassword(path, "pass")
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	for i := 0; i < writers; i++ {
		if _, err := reopened.Get(fmt.Sprintf("conn-%d", i)); err != nil {
			t.Fatalf("entry conn-%d lost to concurrent write: %v", i, err)
		}
	}
}
