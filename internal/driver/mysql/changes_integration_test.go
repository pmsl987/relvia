package mysql

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/ykan821/kingfisher/internal/domain"
)

// TestApplyChangesIntegration verifies the edit applier against a real
// MySQL: committed updates/deletes/inserts, the vanished-row no-op,
// type casts from JSON values, and the whole-set rollback on a
// statement error. Set KF_TEST_MYSQL_DSN to run.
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

	conn, err := openPool(dsn)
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
	// commits as a plain no-op.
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

	// Auto-increment keys surface per insert in InsertedKeys: the
	// client re-locates inserted rows without a refresh-by-query.
	exec("CREATE TABLE `" + schema + "`.auto (id BIGINT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50))")
	autoResult, err := conn.ApplyChanges(ctx, domain.ChangeSet{
		Schema: schema, Table: "auto", KeyColumns: []string{"id"},
		Inserts: []domain.RowInsert{
			{Values: []domain.CellChange{{Column: "name", Value: "one"}}},
			{Values: []domain.CellChange{{Column: "name", Value: "two"}}},
		},
	})
	if err != nil {
		t.Fatalf("auto-increment apply: %v", err)
	}
	if len(autoResult.InsertedKeys) != 2 || autoResult.InsertedKeys[0].(int64) != 1 || autoResult.InsertedKeys[1].(int64) != 2 {
		t.Fatalf("inserted keys must mirror auto-increment ids: %+v", autoResult.InsertedKeys)
	}

	// A zero-value insert is the user's empty insert row: one row of
	// column defaults, its server-assigned key reported like any
	// insert's.
	emptyResult, err := conn.ApplyChanges(ctx, domain.ChangeSet{
		Schema: schema, Table: "auto", KeyColumns: []string{"id"},
		Inserts: []domain.RowInsert{{}},
	})
	if err != nil {
		t.Fatalf("empty insert apply: %v", err)
	}
	if emptyResult.InsertedRows != 1 || len(emptyResult.InsertedKeys) != 1 {
		t.Fatalf("empty insert counts: %+v", emptyResult)
	}
	if emptyResult.InsertedKeys[0].(int64) != 3 {
		t.Fatalf("empty insert key = %v, want 3", emptyResult.InsertedKeys[0])
	}
	var emptyName sql.NullString
	if err := control.QueryRowContext(ctx,
		"SELECT name FROM `"+schema+"`.auto WHERE id = 3").Scan(&emptyName); err != nil {
		t.Fatalf("verify empty insert: %v", err)
	}
	if emptyName.Valid {
		t.Fatalf("empty insert row must hold column defaults, got name=%q", emptyName.String)
	}

	// A vanished row is a no-op, not a failure: the second update
	// targets a row nobody re-inserted — the first update still
	// commits.
	fresh()
	_, err = conn.ApplyChanges(ctx, domain.ChangeSet{
		Schema: schema, Table: "t", KeyColumns: []string{"id"},
		Updates: []domain.RowUpdate{
			{KeyValues: []any{float64(1)}, Sets: []domain.CellChange{{Column: "qty", Value: float64(99)}}},
			{KeyValues: []any{float64(777)}, Sets: []domain.CellChange{{Column: "qty", Value: float64(1)}}},
		},
	})
	if err != nil {
		t.Fatalf("vanished row should commit as a no-op: %v", err)
	}
	if err := control.QueryRowContext(ctx,
		"SELECT qty FROM `"+schema+"`.t WHERE id = 1").Scan(&qty); err != nil {
		t.Fatalf("verify commit: %v", err)
	}
	if qty != 99 {
		t.Fatalf("first update did not commit: qty=%d", qty)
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
