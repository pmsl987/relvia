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
// (secret store). Deleting a connection removes both.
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

	if config.Password != "" {
		if err := service.secrets.Set(config.ID, config.Password); err != nil {
			return domain.ConnConfig{}, fmt.Errorf("connection: save credential: %w", err)
		}
	}
	config.Password = ""
	if err := service.store.SaveConnection(ctx, config); err != nil {
		return domain.ConnConfig{}, err
	}
	return config, nil
}

// Delete removes the config and its credential. A missing credential is
// not an error (best-effort cleanup).
func (service *Service) Delete(ctx context.Context, ref domain.ConnectionRef) (struct{}, error) {
	if err := service.store.DeleteConnection(ctx, ref.ID); err != nil {
		return struct{}{}, err
	}
	if err := service.secrets.Delete(ref.ID); err != nil && !errors.Is(err, secret.ErrNotFound) {
		return struct{}{}, fmt.Errorf("connection: delete credential: %w", err)
	}
	return struct{}{}, nil
}

// Test dials the saved connection and reports liveness and latency.
func (service *Service) Test(ctx context.Context, ref domain.ConnectionRef) (domain.ConnectionTestResult, error) {
	config, err := service.store.GetConnection(ctx, ref.ID)
	if err != nil {
		return domain.ConnectionTestResult{}, err
	}
	if password, err := service.secrets.Get(config.ID); err == nil {
		config.Password = password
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
