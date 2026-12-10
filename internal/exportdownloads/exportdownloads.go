// Package exportdownloads holds the one-shot download tokens of
// browser exports: query.export writes the file server-side and hands
// the client a token, and the /export/download route serves that file
// as an attachment, consuming the token. Entries past the TTL are
// swept — with their files — on the next register, so exports the
// browser never came back for cannot pile up.
package exportdownloads

import (
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/google/uuid"
)

// ttl bounds how long an unclaimed export file survives.
const ttl = time.Hour

type download struct {
	path     string
	filename string
	created  time.Time
}

var (
	mutex   sync.Mutex
	pending = map[string]download{}
)

// sweepOnce clears the temp dir exactly once per process: a fresh
// process owns no exports, so anything already sitting in the dir is
// a leftover from a crashed or restarted predecessor.
var sweepOnce sync.Once

// SweepAll deletes every file in the temp export dir. Called once at
// startup, before any export can register.
func SweepAll() {
	sweepOnce.Do(func() {
		dir := filepath.Join(os.TempDir(), "kingfisher-export")
		entries, err := os.ReadDir(dir)
		if err != nil {
			return // the dir not existing means nothing to sweep
		}
		for _, entry := range entries {
			if !entry.IsDir() {
				_ = os.Remove(filepath.Join(dir, entry.Name()))
			}
		}
	})
}

// TempPath hands out one temp file name per export; the caller writes
// it and registers the download.
func TempPath(format string) string {
	dir := filepath.Join(os.TempDir(), "kingfisher-export")
	_ = os.MkdirAll(dir, 0o755)
	return filepath.Join(dir, uuid.NewString()+"."+format)
}

// Register lists a finished export for one download; registering also
// sweeps expired entries and their files.
func Register(token, path, filename string) {
	mutex.Lock()
	defer mutex.Unlock()
	now := time.Now()
	for key, entry := range pending {
		if now.Sub(entry.created) > ttl {
			_ = os.Remove(entry.path)
			delete(pending, key)
		}
	}
	pending[token] = download{path: path, filename: filename, created: now}
}

// Take consumes the token: the file serves once and the entry dies
// with it.
func Take(token string) (path string, filename string, ok bool) {
	mutex.Lock()
	defer mutex.Unlock()
	entry, held := pending[token]
	if !held {
		return "", "", false
	}
	delete(pending, token)
	return entry.path, entry.filename, true
}
