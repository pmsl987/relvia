// Package relation manages manual column-level relations: CRUD with
// same-schema validation and endpoint existence checks. Stale relations
// (target table/column dropped) are detected lazily at lookup time.
package relation

import (
	"context"

	"github.com/ykan821/kingfisher/internal/domain"
	"github.com/ykan821/kingfisher/internal/service/connector"
	"github.com/ykan821/kingfisher/internal/store"
)

// Service orchestrates relation persistence and validation.
type Service struct {
	store    *store.Store
	resolver *connector.Resolver
}

// New builds the relation service.
func New(store *store.Store, resolver *connector.Resolver) *Service {
	return &Service{store: store, resolver: resolver}
}

// List returns all manual relations of a connection.
func (service *Service) List(ctx context.Context, request domain.RelationListRequest) ([]domain.Relation, error) {
	return service.store.ListRelations(ctx, request.ConnectionID)
}

// Save creates or updates a relation. Validates:
//  1. Same schema (v1 constraint, D15)
//  2. Type is one of the known cardinalities
//  3. At most one relation per (unordered) column pair — updates keep
//     their own row
//  4. Both endpoints exist in the live database metadata
func (service *Service) Save(ctx context.Context, relation domain.Relation) (domain.Relation, error) {
	if err := service.validate(relation); err != nil {
		return domain.Relation{}, err
	}
	if err := service.validateUnique(ctx, relation); err != nil {
		return domain.Relation{}, err
	}
	if err := service.validateEndpoints(ctx, relation); err != nil {
		return domain.Relation{}, err
	}
	if err := service.store.SaveRelation(ctx, relation); err != nil {
		return domain.Relation{}, err
	}
	return relation, nil
}

// Delete removes a relation by ID.
func (service *Service) Delete(ctx context.Context, request domain.RelationDeleteRequest) (struct{}, error) {
	if err := service.store.DeleteRelation(ctx, request.ID); err != nil {
		return struct{}{}, err
	}
	return struct{}{}, nil
}

// Layout reads or writes the ER canvas positions JSON (get/put combined).
func (service *Service) Layout(ctx context.Context, request domain.RelationLayoutRequest) (domain.RelationLayoutResponse, error) {
	if request.Positions != "" {
		if err := service.store.SaveLayout(ctx, request.ConnectionID, request.Schema, request.Positions); err != nil {
			return domain.RelationLayoutResponse{}, err
		}
		return domain.RelationLayoutResponse{Positions: request.Positions}, nil
	}
	positions, err := service.store.GetLayout(ctx, request.ConnectionID, request.Schema)
	if err != nil {
		return domain.RelationLayoutResponse{}, err
	}
	return domain.RelationLayoutResponse{Positions: positions}, nil
}

// validateUnique rejects a second relation between the same unordered
// column pair. The pair is schema-qualified (same-schema constraint makes
// one schema per relation) and normalized by sorting both endpoints.
func (service *Service) validateUnique(ctx context.Context, relation domain.Relation) error {
	existing, err := service.store.ListRelations(ctx, relation.ConnectionID)
	if err != nil {
		return err
	}
	pair := endpointPair(relation)
	for _, other := range existing {
		if other.ID == relation.ID {
			continue // updating an existing relation keeps its own row
		}
		if endpointPair(other) == pair {
			return domain.NewError(domain.ErrCodeRelationDuplicate,
				map[string]any{"from": pair[0], "to": pair[1]},
				"a relation between these columns already exists")
		}
	}
	return nil
}

// endpointPair returns the sorted, schema-qualified column pair as the
// relation's identity for uniqueness checks.
func endpointPair(relation domain.Relation) [2]string {
	pair := [2]string{
		relation.FromSchema + "." + relation.FromTable + "." + relation.FromColumn,
		relation.FromSchema + "." + relation.ToTable + "." + relation.ToColumn,
	}
	if pair[0] > pair[1] {
		pair[0], pair[1] = pair[1], pair[0]
	}
	return pair
}

func (service *Service) validate(relation domain.Relation) error {
	invalid := func(field string) error {
		return domain.NewError(domain.ErrCodeRelationInvalid,
			map[string]any{"field": field}, "")
	}

	switch {
	case relation.ID == "":
		return invalid("id")
	case relation.ConnectionID == "":
		return invalid("connection_id")
	case relation.FromSchema == "":
		return invalid("from_schema")
	case relation.FromTable == "":
		return invalid("from_table")
	case relation.FromColumn == "":
		return invalid("from_column")
	case relation.ToTable == "":
		return invalid("to_table")
	case relation.ToColumn == "":
		return invalid("to_column")
	}

	if relation.FromSchema != relation.ToSchema {
		return domain.NewError(domain.ErrCodeRelationCrossSchema,
			map[string]any{
				"from_schema": relation.FromSchema,
				"to_schema":   relation.ToSchema,
			},
			"cross-schema relations are not supported in v1")
	}

	switch relation.Type {
	case domain.RelationTypeOneToMany, domain.RelationTypeOneToOne, domain.RelationTypeManyToMany:
	default:
		return invalid("type")
	}

	return nil
}

// validateEndpoints checks that both the from and to columns exist in the
// live database metadata. The connection must be reachable.
func (service *Service) validateEndpoints(ctx context.Context, relation domain.Relation) error {
	conn, err := service.resolver.Connect(ctx, relation.ConnectionID)
	if err != nil {
		return err // conn.not_found or credential error from resolver
	}

	fromColumns, err := conn.Columns(ctx, relation.FromSchema, relation.FromTable)
	if err != nil {
		return domain.NewError(domain.ErrCodeRelationEndpoint,
			map[string]any{"endpoint": "from", "table": relation.FromTable},
			err.Error())
	}
	if !columnExists(fromColumns, relation.FromColumn) {
		return domain.NewError(domain.ErrCodeRelationEndpoint,
			map[string]any{"endpoint": "from", "column": relation.FromColumn},
			"column not found")
	}

	toColumns, err := conn.Columns(ctx, relation.ToSchema, relation.ToTable)
	if err != nil {
		return domain.NewError(domain.ErrCodeRelationEndpoint,
			map[string]any{"endpoint": "to", "table": relation.ToTable},
			err.Error())
	}
	if !columnExists(toColumns, relation.ToColumn) {
		return domain.NewError(domain.ErrCodeRelationEndpoint,
			map[string]any{"endpoint": "to", "column": relation.ToColumn},
			"column not found")
	}

	return nil
}

func columnExists(columns []domain.ColumnMeta, name string) bool {
	for _, column := range columns {
		if column.Name == name {
			return true
		}
	}
	return false
}
