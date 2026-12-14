// Package metadata serves database structure: schemas, tables, columns
// and foreign keys, through pooled driver connections.
package metadata

import (
	"context"
	"time"

	"github.com/ykan821/kingfisher/internal/domain"
	"github.com/ykan821/kingfisher/internal/service/connector"
)

// tableNamesTimeout bounds the instance-wide name listing: the
// statement reads the whole server's catalog, and the client must not
// wait on a hung listing longer than this.
const tableNamesTimeout = 10 * time.Second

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

// TableNames lists every schema's table names of a connection in one
// round trip — the tree's open gesture.
func (service *Service) TableNames(ctx context.Context, request domain.SchemaRequest) ([]domain.TableName, error) {
	conn, err := service.resolver.Connect(ctx, request.ConnectionID)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, tableNamesTimeout)
	defer cancel()
	return conn.TableNames(ctx)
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
