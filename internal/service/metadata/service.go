// Package metadata serves database structure: schemas, tables, columns
// and foreign keys, through pooled driver connections.
package metadata

import (
	"context"

	"github.com/ykan821/kingfisher/internal/domain"
	"github.com/ykan821/kingfisher/internal/service/connector"
)

// Service reads structure metadata through the connection resolver.
type Service struct {
	resolver *connector.Resolver
}

// New builds the metadata service.
func New(resolver *connector.Resolver) *Service {
	return &Service{resolver: resolver}
}

// Schemas lists the schemas of a connection.
func (service *Service) Schemas(ctx context.Context, request domain.SchemaRequest) ([]domain.Schema, error) {
	conn, err := service.resolver.Connect(ctx, request.ConnectionID)
	if err != nil {
		return nil, err
	}
	return conn.Schemas(ctx)
}

// Tables lists the tables of one schema.
func (service *Service) Tables(ctx context.Context, request domain.TableRequest) ([]domain.TableMeta, error) {
	conn, err := service.resolver.Connect(ctx, request.ConnectionID)
	if err != nil {
		return nil, err
	}
	return conn.Tables(ctx, request.Schema)
}

// Columns lists the columns of one table.
func (service *Service) Columns(ctx context.Context, request domain.ColumnRequest) ([]domain.ColumnMeta, error) {
	conn, err := service.resolver.Connect(ctx, request.ConnectionID)
	if err != nil {
		return nil, err
	}
	return conn.Columns(ctx, request.Schema, request.Table)
}

// TableInfo reports the statistics and indexes of one table.
func (service *Service) TableInfo(ctx context.Context, request domain.ColumnRequest) (domain.TableInfo, error) {
	conn, err := service.resolver.Connect(ctx, request.ConnectionID)
	if err != nil {
		return domain.TableInfo{}, err
	}
	return conn.TableInfo(ctx, request.Schema, request.Table)
}

// ForeignKeys lists the foreign key edges of one table.
func (service *Service) ForeignKeys(ctx context.Context, request domain.ColumnRequest) ([]domain.FK, error) {
	conn, err := service.resolver.Connect(ctx, request.ConnectionID)
	if err != nil {
		return nil, err
	}
	return conn.ForeignKeys(ctx, request.Schema, request.Table)
}
