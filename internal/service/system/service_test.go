package system

import (
	"context"
	"os"
	"testing"
)

// The wire promise of system.documents_dir: the reported directory
// exists on this machine. An empty dir is the honest no-candidate
// answer; a nonexistent path never is.
func TestDocumentsDirIsValid(t *testing.T) {
	result, err := (&Service{}).DocumentsDir(context.Background())
	if err != nil {
		t.Fatalf("documents dir: %v", err)
	}
	if result.Dir == "" {
		return
	}
	info, err := os.Stat(result.Dir)
	if err != nil || !info.IsDir() {
		t.Fatalf("documents dir %q is not an existing directory", result.Dir)
	}
}
