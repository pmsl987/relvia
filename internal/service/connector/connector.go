// Package connector resolves a saved connection into a live pooled
// driver connection: config from the store, credential from the secret
// store, pooling by the manager. Shared by the metadata and query
// services.
package connector

import (
	"context"
	"errors"

	"github.com/ykan821/kingfisher/internal/domain"
	kingfisherdriver "github.com/ykan821/kingfisher/internal/driver"
	"github.com/ykan821/kingfisher/internal/secret"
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
	config, err := resolver.store.GetConnection(ctx, connectionID)
	if err != nil {
		return nil, err
	}

	password, err := resolver.secrets.Get(config.ID)
	switch {
	case err == nil:
		config.Password = password
	case errors.Is(err, secret.ErrNotFound):
		// No stored credential: connect passwordless.
	default:
		return nil, domain.NewError(domain.ErrCodeConnCredential,
			map[string]any{"id": connectionID}, err.Error())
	}

	return resolver.manager.Get(ctx, config)
}
