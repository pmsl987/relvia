package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/ykan821/kingfisher/internal/domain"
)

const relationColumns = `id, from_connection_id, from_schema, from_table, from_column, from_card,
	to_connection_id, to_schema, to_table, to_column, to_card, type, name, note`

// ListRelations returns all manual relations (the canvas is global).
func (s *Store) ListRelations(ctx context.Context) ([]domain.Relation, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT `+relationColumns+` FROM relations ORDER BY from_table, from_column`)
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
		INSERT INTO relations (id, from_connection_id, from_schema, from_table, from_column, from_card,
			to_connection_id, to_schema, to_table, to_column, to_card, type, name, note, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			from_connection_id = excluded.from_connection_id,
			from_schema = excluded.from_schema,
			from_table = excluded.from_table,
			from_column = excluded.from_column,
			from_card = excluded.from_card,
			to_connection_id = excluded.to_connection_id,
			to_schema = excluded.to_schema,
			to_table = excluded.to_table,
			to_column = excluded.to_column,
			to_card = excluded.to_card,
			type = excluded.type,
			name = excluded.name,
			note = excluded.note,
			updated_at = excluded.updated_at`,
		relation.ID, relation.FromConnectionID,
		relation.FromSchema, relation.FromTable, relation.FromColumn, relation.FromCard,
		relation.ToConnectionID,
		relation.ToSchema, relation.ToTable, relation.ToColumn, relation.ToCard,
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

func scanRelation(row rowScanner) (domain.Relation, error) {
	var relation domain.Relation
	var relationType string
	if err := row.Scan(&relation.ID,
		&relation.FromConnectionID, &relation.FromSchema, &relation.FromTable, &relation.FromColumn, &relation.FromCard,
		&relation.ToConnectionID, &relation.ToSchema, &relation.ToTable, &relation.ToColumn, &relation.ToCard,
		&relationType, &relation.Name, &relation.Note); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return relation, err
		}
		return relation, fmt.Errorf("store: scan relation: %w", err)
	}
	relation.Type = domain.RelationType(relationType)
	return relation, nil
}
