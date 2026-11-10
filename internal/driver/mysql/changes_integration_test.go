package mysql

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/go-sql-driver/mysql"

	"github.com/ykan821/kingfisher/internal/domain"
)

// TestApplyChangesIntegration verifies the edit applier against a real
// MySQL: committed updates/deletes/inserts, the no-op-rewrite affected
// count (clientFoundRows), type casts from JSON values, and the
// whole-set rollback when a located row is gone. Set KF_TEST_MYSQL_DSN
// to run.
func TestApplyChangesIntegration(t *testing.T) {
	dsn := os.Getenv("KF_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("KF_TEST_MYSQL_DSN not set; skipping real-MySQL integration")
	}
	ctx := context.Background()

	control, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatalf("open control: %v", err)
	}
	t.Cleanup(func() { _ = control.Close() })
	if err := control.PingContext(ctx); err != nil {
		t.Fatalf("ping: %v", err)
	}

	schema := fmt.Sprintf("kingfisher_cit_%d", time.Now().UnixNano())
	exec := func(query string) {
		t.Helper()
		if _, err := control.ExecContext(ctx, query); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	exec("CREATE DATABASE `" + schema + "`")
	t.Cleanup(func() { exec("DROP DATABASE `" + schema + "`") })
	exec("CREATE TABLE `" + schema + "`.t (" +
		"id BIGINT PRIMARY KEY, qty INT, name VARCHAR(50) NOT NULL, note VARCHAR(50) NULL)")

	// The applier's affected-row contract depends on clientFoundRows;
	// the production DSN sets it in Connect's settings (mysql.go), the
	// raw test DSN does not — so mirror it here.
	dsnConfig, err := mysql.ParseDSN(dsn)
	if err != nil {
		t.Fatalf("parse dsn: %v", err)
	}
	dsnConfig.ClientFoundRows = true
	conn, err := openPool(dsnConfig.FormatDSN())
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	// Commit path: update (value cast, NULL), insert, delete — one tx.
	seed := func() {
		exec(fmt.Sprintf("INSERT INTO `%s`.t VALUES (1, 10, 'alpha', 'kept'), (2, 20, 'beta', NULL)", schema))
	}
	fresh := func() {
		exec("DELETE FROM `" + schema + "`.t")
		seed()
	}

	fresh()
	result, err := conn.ApplyChanges(ctx, domain.ChangeSet{
		Schema: schema, Table: "t", KeyColumns: []string{"id"},
		Updates: []domain.RowUpdate{{
			KeyValues: []any{float64(1)},
			Sets:      []domain.CellChange{{Column: "qty", Value: float64(11)}, {Column: "note", Value: nil}},
		}},
		Inserts: []domain.RowInsert{{
			Values: []domain.CellChange{{Column: "id", Value: float64(3)}, {Column: "name", Value: "gamma"}},
		}},
		Deletes: []domain.RowDelete{{KeyValues: []any{float64(2)}},
		},
	})
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	if result.UpdatedRows != 1 || result.InsertedRows != 1 || result.DeletedRows != 1 {
		t.Fatalf("unexpected counts: %+v", result)
	}
	var qty int
	var note sql.NullString
	if err := control.QueryRowContext(ctx,
		"SELECT qty, note FROM `"+schema+"`.t WHERE id = 1").Scan(&qty, &note); err != nil {
		t.Fatalf("verify update: %v", err)
	}
	if qty != 11 || note.Valid {
		t.Fatalf("update not applied: qty=%d note=%+v", qty, note)
	}
	var count int
	if err := control.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM `"+schema+"`.t WHERE id IN (2, 3)").Scan(&count); err != nil {
		t.Fatalf("verify insert/delete: %v", err)
	}
	if count != 1 {
		t.Fatalf("insert/delete not applied: count=%d", count)
	}

	// The no-op rewrite: setting a column to the value already stored
	// must succeed (clientFoundRows makes matched rows count), not read
	// as "row vanished".
	_, err = conn.ApplyChanges(ctx, domain.ChangeSet{
		Schema: schema, Table: "t", KeyColumns: []string{"id"},
		Updates: []domain.RowUpdate{{
			KeyValues: []any{float64(1)},
			Sets:      []domain.CellChange{{Column: "qty", Value: float64(11)}},
		}},
	})
	if err != nil {
		t.Fatalf("no-op rewrite should succeed: %v", err)
	}

	// Rollback path: the second update targets a vanished row — the
	// first update must roll back with it.
	fresh()
	_, err = conn.ApplyChanges(ctx, domain.ChangeSet{
		Schema: schema, Table: "t", KeyColumns: []string{"id"},
		Updates: []domain.RowUpdate{
			{KeyValues: []any{float64(1)}, Sets: []domain.CellChange{{Column: "qty", Value: float64(99)}}},
			{KeyValues: []any{float64(777)}, Sets: []domain.CellChange{{Column: "qty", Value: float64(1)}}},
		},
	})
	if err == nil {
		t.Fatal("vanished row should fail the set")
	}
	if coded, ok := err.(*domain.Error); !ok || coded.Code != domain.ErrCodeQueryApplyFailed {
		t.Fatalf("expected coded apply failure, got: %v", err)
	}
	if err := control.QueryRowContext(ctx,
		"SELECT qty FROM `"+schema+"`.t WHERE id = 1").Scan(&qty); err != nil {
		t.Fatalf("verify rollback: %v", err)
	}
	if qty != 10 {
		t.Fatalf("first update rolled back too? qty=%d", qty)
	}

	// Constraint failure rolls the whole set back as well: the second
	// insert violates NOT NULL, the first must not survive it.
	fresh()
	_, err = conn.ApplyChanges(ctx, domain.ChangeSet{
		Schema: schema, Table: "t", KeyColumns: []string{"id"},
		Inserts: []domain.RowInsert{
			{Values: []domain.CellChange{{Column: "id", Value: float64(5)}}},
			{Values: []domain.CellChange{{Column: "id", Value: float64(6)}, {Column: "name", Value: nil}}},
		},
	})
	if err == nil {
		t.Fatal("NOT NULL violation should fail the set")
	}
	if err := control.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM `"+schema+"`.t WHERE id = 5").Scan(&count); err != nil {
		t.Fatalf("verify constraint rollback: %v", err)
	}
	if count != 0 {
		t.Fatal("insert before the failing one should have rolled back")
	}

	// The empty set is rejected before opening a transaction.
	base := domain.ChangeSet{Schema: schema, Table: "t", KeyColumns: []string{"id"}}
	_, err = conn.ApplyChanges(ctx, base)
	if err == nil {
		t.Fatal("empty change set should be rejected")
	}
}
