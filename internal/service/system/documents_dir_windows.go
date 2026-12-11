//go:build windows

package system

import (
	"os"

	"golang.org/x/sys/windows"
)

// defaultDocumentsDir resolves the Windows Documents known folder —
// the shell-owned path, OneDrive redirection included — and falls
// back to the home directory when the folder is missing.
func defaultDocumentsDir() string {
	if dir, err := windows.KnownFolderPath(windows.FOLDERID_Documents, windows.KF_FLAG_DEFAULT); err == nil && dirExists(dir) {
		return dir
	}
	if home, err := os.UserHomeDir(); err == nil && dirExists(home) {
		return home
	}
	return ""
}
