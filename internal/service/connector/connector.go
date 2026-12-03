// Package connector resolves a saved connection into a live pooled
// driver connection: config from the store, credential from the secret
// store, pooling by the manager. Shared by the metadata and query
// services.
package connector

import (
	"context"

	kingfisherdriver "github.com/ykan821/kingfisher/internal/driver"
	"github.com/ykan821/kingfisher/internal/secret"
	"github.com/ykan821/kingfisher/internal/service/connection"
	"github.com/ykan821/kingfisher/internal/store"
)

// Resolver assembles credentials and hands out pooled connections.
type Resolver struct {
	manager *kingfisherdriver.Manager
	store   *store.Store
	secrets secret.Store
}

// New builds the resolver.
func New(manager *kingfisherdriver.Manager, store *store.Store, secrets secret.Store) *Resolver {
	return &Resolver{manager: manager, store: store, secrets: secrets}
}

// Connect returns the pooled connection for a saved connection ID. The
// pool is owned by the manager: never close it.
func (resolver *Resolver) Connect(ctx context.Context, connectionID string) (kingfisherdriver.Conn, error) {
	config, err := connection.LoadConfig(ctx, resolver.store, resolver.secrets, connectionID)
	if err != nil {
		return nil, err
	}
	return resolver.manager.Get(ctx, config)
}
