// Package system exposes runtime information about the application.
package system

import (
	"context"
	"os"
	"runtime"

	"github.com/ykan821/kingfisher/internal/domain"
)

// Service answers runtime-level questions (liveness, version, memory).
type Service struct{}

// New constructs the system service.
func New() *Service { return &Service{} }

// Ping returns basic liveness information.
func (s *Service) Ping(ctx context.Context) (domain.Pong, error) {
	return domain.Pong{Version: domain.Version}, nil
}

// Memory reports this process's memory usage: the OS resident set and
// the Go heap.
func (s *Service) Memory(ctx context.Context) (domain.MemoryStats, error) {
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	return domain.MemoryStats{
		RssBytes:  processRSS(),
		HeapBytes: mem.HeapAlloc,
	}, nil
}

// DocumentsDir reports the machine's default landing directory for
// user files: the OS documents directory (the Windows known folder,
// the Unix ~/Documents when it exists), verified to exist. The home
// directory is the fallback; an empty dir means no valid candidate,
// and the caller stays on its manual pick flow.
func (s *Service) DocumentsDir(ctx context.Context) (domain.DocumentsDirResult, error) {
	return domain.DocumentsDirResult{Dir: defaultDocumentsDir()}, nil
}

// dirExists reports whether path names an existing directory.
func dirExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}
