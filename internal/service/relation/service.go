// Package relation manages manual column-level relations: CRUD with
// per-endpoint existence checks (each endpoint is validated against its
// own connection; cross-schema and cross-instance edges are allowed).
// Stale relations (target table/column dropped) are detected lazily at
// lookup time.
package relation

import (
	"context"

	"github.com/ykan821/kingfisher/internal/domain"
	"github.com/ykan821/kingfisher/internal/service/connector"
	"github.com/ykan821/kingfisher/internal/store"
)

// canvasLayoutKey addresses the single global ER canvas layout row.
const canvasLayoutKey = "_canvas"

// Service orchestrates relation persistence and validation.
type Service struct {
	store    *store.Store
	resolver *connector.Resolver
}

// New builds the relation service.
func New(store *store.Store, resolver *connector.Resolver) *Service {
	return &Service{store: store, resolver: resolver}
}

// List returns all manual relations (the canvas is global).
func (service *Service) List(ctx context.Context, request domain.RelationListRequest) ([]domain.Relation, error) {
	return service.store.ListRelations(ctx)
}

// Save creates or updates a relation. Validates:
//  1. Every endpoint field is present, cards are "1" or "N"
//  2. At most one relation per (unordered) endpoint pair — updates keep
//     their own row
//  3. Both endpoints exist in their own connection's live metadata
//
// Type is derived from the cards and never taken from the client.
func (service *Service) Save(ctx context.Context, relation domain.Relation) (domain.Relation, error) {
	if err := service.validate(relation); err != nil {
		return domain.Relation{}, err
	}
	// Type is derived from the endpoint cards — clients never set it.
	relation.Type = domain.DeriveType(relation.FromCard, relation.ToCard)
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

// Lookup returns the unified edge set: every manual relation plus the
// declared foreign keys of every reachable connection. A manual relation
// overrides an FK on the same column pair (user intent wins). A
// connection that cannot be reached contributes no FK edges (the view
// surfaces reachability separately).
func (service *Service) Lookup(ctx context.Context, request domain.RelationLookupRequest) ([]domain.LookupEdge, error) {
	manual, err := service.store.ListRelations(ctx)
	if err != nil {
		return nil, err
	}

	edges := make([]domain.LookupEdge, 0, len(manual))
	manualPairs := make(map[string]bool, len(manual))
	for _, relation := range manual {
		edges = append(edges, domain.LookupEdge{
			Source: "manual",
			ID:     relation.ID, Type: relation.Type, Name: relation.Name,
			FromCard: relation.FromCard, ToCard: relation.ToCard,
			FromConnectionID: relation.FromConnectionID,
			FromSchema:       relation.FromSchema,
			FromTable:        relation.FromTable,
			FromColumn:       relation.FromColumn,
			ToConnectionID:   relation.ToConnectionID,
			ToSchema:         relation.ToSchema,
			ToTable:          relation.ToTable,
			ToColumn:         relation.ToColumn,
		})
		manualPairs[edgePairKey(relation.FromConnectionID, relation.FromSchema, relation.FromTable, relation.FromColumn,
			relation.ToConnectionID, relation.ToSchema, relation.ToTable, relation.ToColumn)] = true
	}

	connections, err := service.store.ListConnections(ctx)
	if err != nil {
		return nil, err
	}
	for _, connection := range connections {
		conn, err := service.resolver.Connect(ctx, connection.ID)
		if err != nil {
			// Unreachable connection: its manual edges still show, its
			// declared FKs do not (no metadata source).
			continue
		}
		foreignKeys, err := conn.AllForeignKeys(ctx)
		if err != nil {
			return nil, domain.NewError(domain.ErrCodeRelationEndpoint,
				map[string]any{"connection": connection.ID}, err.Error())
		}
		for _, foreignKey := range foreignKeys {
			key := edgePairKey(connection.ID, foreignKey.Schema, foreignKey.Table, foreignKey.Column,
				connection.ID, foreignKey.RefSchema, foreignKey.RefTable, foreignKey.RefColumn)
			if manualPairs[key] {
				continue // manual relation wins on the same pair
			}
			edges = append(edges, domain.LookupEdge{
				Source: "fk",
				// FK side is the many (N) side by construction.
				FromConnectionID: connection.ID,
				FromSchema:       foreignKey.Schema,
				FromTable:        foreignKey.Table,
				FromColumn:       foreignKey.Column,
				ToConnectionID:   connection.ID,
				ToSchema:         foreignKey.RefSchema,
				ToTable:          foreignKey.RefTable,
				ToColumn:         foreignKey.RefColumn,
			})
		}
	}
	return edges, nil
}

// edgePairKey builds the unordered, connection-qualified endpoint-pair
// identity shared by lookup dedup.
func edgePairKey(fromConn, fromSchema, fromTable, fromColumn,
	toConn, toSchema, toTable, toColumn string,
) string {
	pair := sortedPair(
		fromConn+"."+fromSchema+"."+fromTable+"."+fromColumn,
		toConn+"."+toSchema+"."+toTable+"."+toColumn,
	)
	return pair[0] + "|" + pair[1]
}

// Delete removes a relation by ID.
func (service *Service) Delete(ctx context.Context, request domain.RelationDeleteRequest) (struct{}, error) {
	if err := service.store.DeleteRelation(ctx, request.ID); err != nil {
		return struct{}{}, err
	}
	return struct{}{}, nil
}

// Layout reads or writes the global ER canvas positions JSON (get/put
// combined).
func (service *Service) Layout(ctx context.Context, request domain.RelationLayoutRequest) (domain.RelationLayoutResponse, error) {
	if request.Positions != "" {
		if err := service.store.SaveLayout(ctx, canvasLayoutKey, canvasLayoutKey, request.Positions); err != nil {
			return domain.RelationLayoutResponse{}, err
		}
		return domain.RelationLayoutResponse{Positions: request.Positions}, nil
	}
	positions, err := service.store.GetLayout(ctx, canvasLayoutKey, canvasLayoutKey)
	if err != nil {
		return domain.RelationLayoutResponse{}, err
	}
	return domain.RelationLayoutResponse{Positions: positions}, nil
}

// validateUnique rejects a second relation between the same unordered
// endpoint pair; the pair is connection-qualified and normalized by
// sorting both endpoints.
func (service *Service) validateUnique(ctx context.Context, relation domain.Relation) error {
	existing, err := service.store.ListRelations(ctx)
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

// endpointPair returns the sorted, fully qualified endpoint pair as the
// relation's identity for uniqueness checks.
func endpointPair(relation domain.Relation) [2]string {
	return sortedPair(
		relation.FromConnectionID+"."+relation.FromSchema+"."+relation.FromTable+"."+relation.FromColumn,
		relation.ToConnectionID+"."+relation.ToSchema+"."+relation.ToTable+"."+relation.ToColumn,
	)
}

// sortedPair puts two endpoints in canonical order: the unordered pair
// is the relation's identity across lookup dedup and uniqueness checks.
func sortedPair(left, right string) [2]string {
	if left > right {
		left, right = right, left
	}
	return [2]string{left, right}
}

func (service *Service) validate(relation domain.Relation) error {
	invalid := func(field string) error {
		return domain.NewError(domain.ErrCodeRelationInvalid,
			map[string]any{"field": field}, "")
	}

	switch {
	case relation.ID == "":
		return invalid("id")
	case relation.FromConnectionID == "":
		return invalid("from_connection_id")
	case relation.FromSchema == "":
		return invalid("from_schema")
	case relation.FromTable == "":
		return invalid("from_table")
	case relation.FromColumn == "":
		return invalid("from_column")
	case relation.ToConnectionID == "":
		return invalid("to_connection_id")
	case relation.ToSchema == "":
		return invalid("to_schema")
	case relation.ToTable == "":
		return invalid("to_table")
	case relation.ToColumn == "":
		return invalid("to_column")
	}

	switch relation.FromCard {
	case "1", "N":
	default:
		return invalid("from_card")
	}
	switch relation.ToCard {
	case "1", "N":
	default:
		return invalid("to_card")
	}

	return nil
}

// validateEndpoints checks that both endpoints exist in the live
// metadata of their own connection. Connections must be reachable.
func (service *Service) validateEndpoints(ctx context.Context, relation domain.Relation) error {
	endpoints := []struct {
		kind, connectionID, schema, table, column string
	}{
		{"from", relation.FromConnectionID, relation.FromSchema, relation.FromTable, relation.FromColumn},
		{"to", relation.ToConnectionID, relation.ToSchema, relation.ToTable, relation.ToColumn},
	}
	for _, endpoint := range endpoints {
		conn, err := service.resolver.Connect(ctx, endpoint.connectionID)
		if err != nil {
			return err // conn.not_found or credential error from resolver
		}
		columns, err := conn.Columns(ctx, endpoint.schema, endpoint.table)
		if err != nil {
			return domain.NewError(domain.ErrCodeRelationEndpoint,
				map[string]any{"endpoint": endpoint.kind, "table": endpoint.table},
				err.Error())
		}
		if !columnExists(columns, endpoint.column) {
			return domain.NewError(domain.ErrCodeRelationEndpoint,
				map[string]any{"endpoint": endpoint.kind, "column": endpoint.column},
				"column not found")
		}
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
