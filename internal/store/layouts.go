package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// GetLayout returns the ER canvas positions JSON for a connection+schema.
// Empty JSON when no layout is saved.
func (s *Store) GetLayout(ctx context.Context, connectionID, schema string) (string, error) {
	var positions string
	err := s.db.QueryRowContext(ctx,
		`SELECT positions FROM relation_layouts WHERE connection_id = ? AND schema = ?`,
		connectionID, schema).Scan(&positions)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "{}", nil
		}
		return "", fmt.Errorf("store: get layout: %w", err)
	}
	return positions, nil
}

// SaveLayout upserts the ER canvas positions JSON.
func (s *Store) SaveLayout(ctx context.Context, connectionID, schema, positions string) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO relation_layouts (connection_id, schema, positions)
		VALUES (?, ?, ?)
		ON CONFLICT(connection_id, schema) DO UPDATE SET
			positions = excluded.positions`,
		connectionID, schema, positions)
	if err != nil {
		return fmt.Errorf("store: save layout: %w", err)
	}
	return nil
}
