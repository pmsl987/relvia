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

	"github.com/ykan821/relvia/internal/domain"
	relviadriver "github.com/ykan821/relvia/internal/driver"
	"github.com/ykan821/relvia/internal/secret"
	"github.com/ykan821/relvia/internal/store"
)

// Service orchestrates connection configs (store), credentials (secret
// store), and the connection pool (manager).
//
// Ordering discipline (orphan prevention): Save writes the config row
// before the credential; Delete removes the credential, then the row,
// then the pooled connection. A failure at any step leaves a state that
// a retry converges from — never an unreferenced credential.
type Service struct {
	store   *store.Store
	secrets secret.Store
	manager *relviadriver.Manager
}

// New builds the connection service.
func New(store *store.Store, secrets secret.Store, manager *relviadriver.Manager) *Service {
	return &Service{store: store, secrets: secrets, manager: manager}
}

// List returns all saved connections, without passwords.
func (service *Service) List(ctx context.Context) ([]domain.ConnConfig, error) {
	return service.store.ListConnections(ctx)
}

// Save creates (empty ID) or updates a connection. A non-empty password
// replaces the stored credential; an empty one keeps the existing.
// Updating an existing connection evicts any active pool built from the
// prior parameters.
func (service *Service) Save(ctx context.Context, config domain.ConnConfig) (domain.ConnConfig, error) {
	if err := validate(config); err != nil {
		return domain.ConnConfig{}, err
	}
	updating := config.ID != ""
	if !updating {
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
	if updating {
		service.manager.Remove(config.ID)
	}
	return config, nil
}

// Close drops the pooled connection for a saved connection without
// removing its config or credential. Closing an unopened ID is a no-op.
func (service *Service) Close(_ context.Context, ref domain.ConnectionRef) (struct{}, error) {
	if ref.ID == "" {
		return struct{}{}, domain.NewError(domain.ErrCodeConnInvalid, map[string]any{"field": "id"}, "")
	}
	service.manager.Remove(ref.ID)
	return struct{}{}, nil
}

// Delete removes the credential first, then the config row together with
// its dependent data (relations, ER layouts) in one transaction, then the
// pooled connection. The pool goes last: while the row exists another
// request can re-dial it; once the row is gone no new taker can appear,
// so the teardown covers exactly the in-flight users. A missing
// credential is tolerated; a failing one aborts before anything is gone,
// so a retry can always finish the cleanup.
func (service *Service) Delete(ctx context.Context, ref domain.ConnectionRef) (struct{}, error) {
	if err := service.secrets.Delete(ref.ID); err != nil && !errors.Is(err, secret.ErrNotFound) {
		return struct{}{}, fmt.Errorf("connection: delete credential: %w", err)
	}
	if err := service.store.DeleteConnectionCascade(ctx, ref.ID); err != nil {
		return struct{}{}, err
	}
	service.manager.Remove(ref.ID)
	return struct{}{}, nil
}

// attachStoredCredential fills the config's password from the secret
// store: a stored credential rides in, a missing one dials passwordless,
// and a failing store aborts with the coded conn.credential error — the
// one switch every dial site resolves through.
func attachStoredCredential(secrets secret.Store, config domain.ConnConfig) (domain.ConnConfig, error) {
	password, err := secrets.Get(config.ID)
	switch {
	case err == nil:
		config.Password = password
	case errors.Is(err, secret.ErrNotFound):
		// No stored credential: connect passwordless.
	default:
		return domain.ConnConfig{}, domain.NewError(domain.ErrCodeConnCredential,
			map[string]any{"id": config.ID}, err.Error())
	}
	return config, nil
}

// LoadConfig returns a saved connection's config with its credential
// attached; a missing credential means passwordless. Every dial site
// (pooled or probe) resolves through this one path.
func LoadConfig(ctx context.Context, store *store.Store, secrets secret.Store, connectionID string) (domain.ConnConfig, error) {
	config, err := store.GetConnection(ctx, connectionID)
	if err != nil {
		return domain.ConnConfig{}, err
	}
	return attachStoredCredential(secrets, config)
}

// Test dials the saved connection and reports liveness and true
// connect latency (the ping is the first round trip on a fresh pool).
func (service *Service) Test(ctx context.Context, ref domain.ConnectionRef) (domain.ConnectionTestResult, error) {
	config, err := LoadConfig(ctx, service.store, service.secrets, ref.ID)
	if err != nil {
		return domain.ConnectionTestResult{}, err
	}
	return probe(ctx, config)
}

// TestConfig dials the given config without saving it. An empty password
// on an existing ID falls back to the stored credential — the same
// "empty keeps the existing" contract as Save.
func (service *Service) TestConfig(ctx context.Context, config domain.ConnConfig) (domain.ConnectionTestResult, error) {
	if err := validate(config); err != nil {
		return domain.ConnectionTestResult{}, err
	}
	if config.ID != "" && config.Password == "" {
		var err error
		config, err = attachStoredCredential(service.secrets, config)
		if err != nil {
			return domain.ConnectionTestResult{}, err
		}
	}
	return probe(ctx, config)
}

func probe(ctx context.Context, config domain.ConnConfig) (domain.ConnectionTestResult, error) {
	drv, err := relviadriver.Lookup(config.Driver)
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
