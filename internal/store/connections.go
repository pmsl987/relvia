package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/ykan821/kingfisher/internal/domain"
)

// ownerLocal is the constant owner recorded on every row; it reserves
// the multi-user evolution without modelling users yet.
const ownerLocal = "local"

const connectionColumns = `id, name, driver, host, port, user, database, params, readonly`

// ListConnections returns all saved connections ordered by name.
func (s *Store) ListConnections(ctx context.Context) ([]domain.ConnConfig, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT `+connectionColumns+` FROM connections ORDER BY name`)
	if err != nil {
		return nil, fmt.Errorf("store: list connections: %w", err)
	}
	defer rows.Close()

	// Initialize to an empty slice: a nil slice would cross the wire as
	// JSON null and break array contracts client-side.
	configs := make([]domain.ConnConfig, 0)
	for rows.Next() {
		config, err := scanConnection(rows)
		if err != nil {
			return nil, err
		}
		configs = append(configs, config)
	}
	return configs, rows.Err()
}

// GetConnection returns one connection by ID.
func (s *Store) GetConnection(ctx context.Context, id string) (domain.ConnConfig, error) {
	row := s.db.QueryRowContext(ctx,
		`SELECT `+connectionColumns+` FROM connections WHERE id = ?`, id)
	config, err := scanConnection(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ConnConfig{}, domain.NewError(domain.ErrCodeConnNotFound,
			map[string]interface{}{"id": id}, "")
	}
	return config, err
}

// SaveConnection inserts or updates a connection. The Password field is
// never persisted; credentials belong to the secret store.
func (s *Store) SaveConnection(ctx context.Context, config domain.ConnConfig) error {
	stored := config.Params
	if stored == nil {
		stored = map[string]string{} // marshals to {} instead of null
	}
	params, err := json.Marshal(stored)
	if err != nil {
		return fmt.Errorf("store: marshal params: %w", err)
	}
	now := time.Now().UTC().Format(time.RFC3339)

	_, err = s.db.ExecContext(ctx, `
		INSERT INTO connections (id, owner, name, driver, host, port, user, database, params, readonly, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			driver = excluded.driver,
			host = excluded.host,
			port = excluded.port,
			user = excluded.user,
			database = excluded.database,
			params = excluded.params,
			readonly = excluded.readonly,
			updated_at = excluded.updated_at`,
		config.ID, ownerLocal, config.Name, config.Driver, config.Host, config.Port,
		config.User, config.Database, string(params), config.ReadOnly, now, now)
	if err != nil {
		return fmt.Errorf("store: save connection: %w", err)
	}
	return nil
}

// DeleteConnection removes a connection by ID.
func (s *Store) DeleteConnection(ctx context.Context, id string) error {
	result, err := s.db.ExecContext(ctx,
		`DELETE FROM connections WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("store: delete connection: %w", err)
	}
	if deleted, _ := result.RowsAffected(); deleted == 0 {
		return domain.NewError(domain.ErrCodeConnNotFound, map[string]interface{}{"id": id}, "")
	}
	return nil
}

// DeleteConnectionCascade removes a connection together with its dependent
// rows (relations, ER layouts) in one transaction — a partial failure
// leaves everything intact instead of orphaning dependents.
func (s *Store) DeleteConnectionCascade(ctx context.Context, id string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("store: delete connection cascade: %w", err)
	}
	defer tx.Rollback()

	if _, err := tx.ExecContext(ctx,
		`DELETE FROM relations WHERE from_connection_id = ? OR to_connection_id = ?`, id, id); err != nil {
		return fmt.Errorf("store: cascade relations: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM relation_layouts WHERE connection_id = ?`, id); err != nil {
		return fmt.Errorf("store: cascade layouts: %w", err)
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM connections WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("store: delete connection: %w", err)
	}
	if deleted, _ := result.RowsAffected(); deleted == 0 {
		return domain.NewError(domain.ErrCodeConnNotFound, map[string]any{"id": id}, "")
	}
	return tx.Commit()
}

// rowScanner is satisfied by both *sql.Row and *sql.Rows.
type rowScanner interface{ Scan(dest ...any) error }

func scanConnection(row rowScanner) (domain.ConnConfig, error) {
	var config domain.ConnConfig
	var params string
	if err := row.Scan(&config.ID, &config.Name, &config.Driver, &config.Host, &config.Port,
		&config.User, &config.Database, &params, &config.ReadOnly); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return config, err
		}
		return config, fmt.Errorf("store: scan connection: %w", err)
	}
	if err := json.Unmarshal([]byte(params), &config.Params); err != nil {
		return config, fmt.Errorf("store: unmarshal params: %w", err)
	}
	return config, nil
}
