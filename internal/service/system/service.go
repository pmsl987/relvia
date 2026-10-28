// Package system exposes runtime information about the application.
package system

import (
	"context"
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
