// Package app is the composition root: it constructs the dependency graph,
// owns the service registry, and manages the application lifecycle.
package app

import (
	"context"
	"fmt"
	"os"
	"path/filepath"

	_ "github.com/ykan821/kingfisher/internal/driver/mysql" // register the mysql driver

	kingfisherdriver "github.com/ykan821/kingfisher/internal/driver"
	"github.com/ykan821/kingfisher/internal/exportdownloads"
	"github.com/ykan821/kingfisher/internal/secret"
	"github.com/ykan821/kingfisher/internal/service/cancel"
	"github.com/ykan821/kingfisher/internal/service/connection"
	"github.com/ykan821/kingfisher/internal/service/connector"
	"github.com/ykan821/kingfisher/internal/service/metadata"
	"github.com/ykan821/kingfisher/internal/service/query"
	"github.com/ykan821/kingfisher/internal/service/relation"
	"github.com/ykan821/kingfisher/internal/service/structure"
	"github.com/ykan821/kingfisher/internal/service/system"
	"github.com/ykan821/kingfisher/internal/store"
)

// App holds every constructed service for registration by transports.
type App struct {
	System     *system.Service
	Connection *connection.Service
	Metadata   *metadata.Service
	Query      *query.Service
	Relation   *relation.Service
	Structure  *structure.Service

	store   *store.Store
	manager *kingfisherdriver.Manager
}

// New assembles the application. dataDir holds the SQLite database and,
// in the server form, the encrypted secrets file.
func New(dataDir string) (*App, error) {
	storeInstance, err := store.Open(context.Background(), filepath.Join(dataDir, "kingfisher.db"))
	if err != nil {
		return nil, fmt.Errorf("app: open store: %w", err)
	}
	secrets, err := openSecrets(dataDir)
	if err != nil {
		_ = storeInstance.Close() // cleanup path: the open error is what matters
		return nil, err
	}
	manager := kingfisherdriver.NewManager(trackedConnectionIDs(storeInstance))
	resolver := connector.New(manager, storeInstance, secrets)
	cancels := cancel.New()
	// The temp export dir may hold leftovers from a crashed or
	// restarted predecessor — a fresh process owns none of them.
	exportdownloads.SweepAll()
	return &App{
		System:     system.New(),
		Connection: connection.New(storeInstance, secrets, manager),
		Metadata:   metadata.New(resolver),
		Query:      query.New(resolver, cancels),
		Relation:   relation.New(storeInstance, resolver),
		Structure:  structure.New(resolver, cancels),
		store:      storeInstance,
		manager:    manager,
	}, nil
}

// Close releases resources; callers must log the returned error (WAL flush).
func (application *App) Close() error {
	application.manager.Close()
	return application.store.Close()
}

// DefaultDataDir returns the default data directory: the user config
// directory when the platform provides one, ./data otherwise.
func DefaultDataDir() string {
	if dir, err := os.UserConfigDir(); err == nil {
		return filepath.Join(dir, "kingfisher")
	}
	return "data"
}

// trackedConnectionIDs adapts the store to the pool's orphan sweep:
// pooled connections whose config row is gone are closed on the next
// reaper tick.
func trackedConnectionIDs(storeInstance *store.Store) kingfisherdriver.Tracker {
	return func(ctx context.Context) (map[string]struct{}, error) {
		configs, err := storeInstance.ListConnections(ctx)
		if err != nil {
			return nil, err
		}
		tracked := make(map[string]struct{}, len(configs))
		for _, config := range configs {
			tracked[config.ID] = struct{}{}
		}
		return tracked, nil
	}
}

// openSecrets picks the credential backend: a master-passphrase file when
// KF_PASSPHRASE is set (server form), the OS keyring otherwise (desktop).
func openSecrets(dataDir string) (secret.Store, error) {
	passphrase := os.Getenv("KF_PASSPHRASE")
	if passphrase == "" {
		return secret.NewKeyringStore("kingfisher"), nil
	}
	secrets, err := secret.OpenMasterPassword(filepath.Join(dataDir, "secrets.bin"), passphrase)
	if err != nil {
		return nil, fmt.Errorf("app: open secrets: %w", err)
	}
	return secrets, nil
}
