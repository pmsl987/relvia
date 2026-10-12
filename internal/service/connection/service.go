// Package connection manages saved database connections: config
// persistence, credential storage, and connectivity probes.
package connection

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"github.com/ykan821/kingfisher/internal/domain"
	kingfisherdriver "github.com/ykan821/kingfisher/internal/driver"
	"github.com/ykan821/kingfisher/internal/secret"
	"github.com/ykan821/kingfisher/internal/store"
)

// Service orchestrates connection configs (store) and credentials
// (secret store).
//
// Ordering discipline (orphan prevention): Save writes the config row
// before the credential, Delete removes the credential before the row.
// A failure at any step leaves a state that a retry converges from —
// never an unreferenced credential.
type Service struct {
	store   *store.Store
	secrets secret.Store
}

// New builds the connection service.
func New(store *store.Store, secrets secret.Store) *Service {
	return &Service{store: store, secrets: secrets}
}

// List returns all saved connections, without passwords.
func (service *Service) List(ctx context.Context) ([]domain.ConnConfig, error) {
	return service.store.ListConnections(ctx)
}

// Save creates (empty ID) or updates a connection. A non-empty password
// replaces the stored credential; an empty one keeps the existing.
func (service *Service) Save(ctx context.Context, config domain.ConnConfig) (domain.ConnConfig, error) {
	if err := validate(config); err != nil {
		return domain.ConnConfig{}, err
	}
	if config.ID == "" {
		config.ID = newConnectionID()
	}

	password := config.Password
	config.Password = ""
	if err := service.store.SaveConnection(ctx, config); err != nil {
		return domain.ConnConfig{}, err
	}
	if password != "" {
		if err := service.secrets.Set(config.ID, password); err != nil {
			// The row exists; retrying the same save converges.
			return domain.ConnConfig{}, fmt.Errorf("connection: save credential: %w", err)
		}
	}
	return config, nil
}

// Delete removes the credential first, then the config row together with
// its dependent data (relations, ER layouts) in one transaction. A missing
// credential is tolerated; a failing one aborts before anything is gone,
// so a retry can always finish the cleanup.
func (service *Service) Delete(ctx context.Context, ref domain.ConnectionRef) (struct{}, error) {
	if err := service.secrets.Delete(ref.ID); err != nil && !errors.Is(err, secret.ErrNotFound) {
		return struct{}{}, fmt.Errorf("connection: delete credential: %w", err)
	}
	if err := service.store.DeleteConnectionCascade(ctx, ref.ID); err != nil {
		return struct{}{}, err
	}
	return struct{}{}, nil
}

// Test dials the saved connection and reports liveness and true
// connect latency (the ping is the first round trip on a fresh pool).
func (service *Service) Test(ctx context.Context, ref domain.ConnectionRef) (domain.ConnectionTestResult, error) {
	config, err := service.store.GetConnection(ctx, ref.ID)
	if err != nil {
		return domain.ConnectionTestResult{}, err
	}

	password, err := service.secrets.Get(config.ID)
	switch {
	case err == nil:
		config.Password = password
	case errors.Is(err, secret.ErrNotFound):
		// No stored credential: dial passwordless.
	default:
		return domain.ConnectionTestResult{}, domain.NewError(domain.ErrCodeConnCredential,
			map[string]any{"id": ref.ID}, err.Error())
	}

	drv, err := kingfisherdriver.Lookup(config.Driver)
	if err != nil {
		return domain.ConnectionTestResult{}, err
	}
	conn, err := drv.Connect(ctx, config)
	if err != nil {
		return domain.ConnectionTestResult{}, err
	}
	defer func() { _ = conn.Close() }() // cleanup path: the probe result is what matters

	started := time.Now()
	if err := conn.Ping(ctx); err != nil {
		return domain.ConnectionTestResult{}, err
	}
	return domain.ConnectionTestResult{OK: true, LatencyMs: time.Since(started).Milliseconds()}, nil
}

func validate(config domain.ConnConfig) error {
	missing := func(field string) error {
		return domain.NewError(domain.ErrCodeConnInvalid,
			map[string]any{"field": field}, "")
	}
	switch {
	case config.Name == "":
		return missing("name")
	case config.Driver == "":
		return missing("driver")
	case config.Host == "":
		return missing("host")
	case config.Port <= 0 || config.Port > 65535:
		return missing("port")
	case config.User == "":
		return missing("user")
	}
	return nil
}

func newConnectionID() string {
	bytes := make([]byte, 8)
	if _, err := rand.Read(bytes); err != nil {
		panic("connection: crypto/rand unavailable: " + err.Error())
	}
	return hex.EncodeToString(bytes)
}
