// Package system exposes runtime information about the application.
package system

import (
	"context"

	"github.com/ykan821/kingfisher/internal/domain"
)

// Service answers runtime-level questions (liveness, version).
type Service struct{}

// New constructs the system service.
func New() *Service { return &Service{} }

// Ping returns basic liveness information.
func (s *Service) Ping(ctx context.Context) (domain.Pong, error) {
	return domain.Pong{Version: domain.Version}, nil
}
