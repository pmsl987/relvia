//go:build !windows

package system

import (
	"os"
	"path/filepath"
)

// defaultDocumentsDir prefers ~/Documents when it exists and falls
// back to the home directory: Unix desktops differ in what they
// pre-create, and the home directory is the one spot every install
// has.
func defaultDocumentsDir() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	documents := filepath.Join(home, "Documents")
	if dirExists(documents) {
		return documents
	}
	if dirExists(home) {
		return home
	}
	return ""
}
