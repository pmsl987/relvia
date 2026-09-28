// Package metadata serves database structure: schemas, tables, columns
// and foreign keys. It assembles credentials and delegates to pooled
// driver connections.
package metadata

import (
	"context"
	"errors"

	"github.com/ykan821/kingfisher/internal/domain"
	kingfisherdriver "github.com/ykan821/kingfisher/internal/driver"
	"github.com/ykan821/kingfisher/internal/secret"
	"github.com/ykan821/kingfisher/internal/store"
)

// Service reads structure metadata through the connection manager.
type Service struct {
	manager *kingfisherdriver.Manager
	store   *store.Store
	secrets secret.Store
}

// New builds the metadata service.
func New(manager *kingfisherdriver.Manager, store *store.Store, secrets secret.Store) *Service {
	return &Service{manager: manager, store: store, secrets: secrets}
}

// Schemas lists the schemas of a connection.
func (service *Service) Schemas(ctx context.Context, request domain.SchemaRequest) ([]domain.Schema, error) {
	conn, err := service.connect(ctx, request.ConnectionID)
	if err != nil {
		return nil, err
	}
	return conn.Schemas(ctx)
}

// Tables lists the tables of one schema.
func (service *Service) Tables(ctx context.Context, request domain.TableRequest) ([]domain.TableMeta, error) {
	conn, err := service.connect(ctx, request.ConnectionID)
	if err != nil {
		return nil, err
	}
	return conn.Tables(ctx, request.Schema)
}

// Columns lists the columns of one table.
func (service *Service) Columns(ctx context.Context, request domain.ColumnRequest) ([]domain.ColumnMeta, error) {
	conn, err := service.connect(ctx, request.ConnectionID)
	if err != nil {
		return nil, err
	}
	return conn.Columns(ctx, request.Schema, request.Table)
}

// ForeignKeys lists the foreign key edges of one table.
func (service *Service) ForeignKeys(ctx context.Context, request domain.ColumnRequest) ([]domain.FK, error) {
	conn, err := service.connect(ctx, request.ConnectionID)
	if err != nil {
		return nil, err
	}
	return conn.ForeignKeys(ctx, request.Schema, request.Table)
}

// connect assembles the config with its credential and returns the
// pooled connection. The pool is owned by the manager: never close it.
func (service *Service) connect(ctx context.Context, connectionID string) (kingfisherdriver.Conn, error) {
	config, err := service.store.GetConnection(ctx, connectionID)
	if err != nil {
		return nil, err
	}

	password, err := service.secrets.Get(config.ID)
	switch {
	case err == nil:
		config.Password = password
	case errors.Is(err, secret.ErrNotFound):
		// No stored credential: connect passwordless.
	default:
		return nil, domain.NewError(domain.ErrCodeConnCredential,
			map[string]any{"id": connectionID}, err.Error())
	}

	conn, err := service.manager.Get(ctx, config)
	if err != nil {
		return nil, err
	}
	return conn, nil
}
