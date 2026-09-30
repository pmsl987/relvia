package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/ykan821/kingfisher/internal/domain"
)

const relationColumns = `id, connection_id, from_schema, from_table, from_column, to_schema, to_table, to_column, type, name, note`

// ListRelations returns all manual relations of one connection.
func (s *Store) ListRelations(ctx context.Context, connectionID string) ([]domain.Relation, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT `+relationColumns+` FROM relations WHERE connection_id = ? ORDER BY from_table, from_column`,
		connectionID)
	if err != nil {
		return nil, fmt.Errorf("store: list relations: %w", err)
	}
	defer rows.Close()

	relations := make([]domain.Relation, 0)
	for rows.Next() {
		relation, err := scanRelation(rows)
		if err != nil {
			return nil, err
		}
		relations = append(relations, relation)
	}
	return relations, rows.Err()
}

// GetRelation returns one relation by ID.
func (s *Store) GetRelation(ctx context.Context, id string) (domain.Relation, error) {
	row := s.db.QueryRowContext(ctx,
		`SELECT `+relationColumns+` FROM relations WHERE id = ?`, id)
	relation, err := scanRelation(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Relation{}, domain.NewError(domain.ErrCodeRelationNotFound,
			map[string]any{"id": id}, "")
	}
	return relation, err
}

// SaveRelation inserts or updates a relation (upsert by ID).
func (s *Store) SaveRelation(ctx context.Context, relation domain.Relation) error {
	now := time.Now().UTC().Format(time.RFC3339)
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO relations (id, connection_id, from_schema, from_table, from_column,
			to_schema, to_table, to_column, type, name, note, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			from_schema = excluded.from_schema,
			from_table = excluded.from_table,
			from_column = excluded.from_column,
			to_schema = excluded.to_schema,
			to_table = excluded.to_table,
			to_column = excluded.to_column,
			type = excluded.type,
			name = excluded.name,
			note = excluded.note,
			updated_at = excluded.updated_at`,
		relation.ID, relation.ConnectionID,
		relation.FromSchema, relation.FromTable, relation.FromColumn,
		relation.ToSchema, relation.ToTable, relation.ToColumn,
		string(relation.Type), relation.Name, relation.Note, now, now)
	if err != nil {
		return fmt.Errorf("store: save relation: %w", err)
	}
	return nil
}

// DeleteRelation removes a relation by ID.
func (s *Store) DeleteRelation(ctx context.Context, id string) error {
	result, err := s.db.ExecContext(ctx,
		`DELETE FROM relations WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("store: delete relation: %w", err)
	}
	if deleted, _ := result.RowsAffected(); deleted == 0 {
		return domain.NewError(domain.ErrCodeRelationNotFound,
			map[string]any{"id": id}, "")
	}
	return nil
}

// DeleteRelationsByConnection removes all relations of a connection (cascade).
func (s *Store) DeleteRelationsByConnection(ctx context.Context, connectionID string) error {
	_, err := s.db.ExecContext(ctx,
		`DELETE FROM relations WHERE connection_id = ?`, connectionID)
	if err != nil {
		return fmt.Errorf("store: delete relations by connection: %w", err)
	}
	return nil
}

func scanRelation(row rowScanner) (domain.Relation, error) {
	var relation domain.Relation
	var relationType string
	if err := row.Scan(&relation.ID, &relation.ConnectionID,
		&relation.FromSchema, &relation.FromTable, &relation.FromColumn,
		&relation.ToSchema, &relation.ToTable, &relation.ToColumn,
		&relationType, &relation.Name, &relation.Note); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return relation, err
		}
		return relation, fmt.Errorf("store: scan relation: %w", err)
	}
	relation.Type = domain.RelationType(relationType)
	return relation, nil
}
