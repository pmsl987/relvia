package mysql

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"testing"
	"time"

	_ "github.com/go-sql-driver/mysql"
)

// TestMetadataIntegration verifies the information_schema queries against
// a real MySQL server. Set KF_TEST_MYSQL_DSN to run, e.g.
//
//	KF_TEST_MYSQL_DSN='root:123456@tcp(127.0.0.1:3306)/' go test ./internal/driver/mysql/
func TestMetadataIntegration(t *testing.T) {
	dsn := os.Getenv("KF_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("KF_TEST_MYSQL_DSN not set; skipping real-MySQL integration")
	}
	ctx := context.Background()

	control, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatalf("open control: %v", err)
	}
	// Cleanups run LIFO: the control handle must close after the DROP.
	t.Cleanup(func() { _ = control.Close() })
	if err := control.PingContext(ctx); err != nil {
		t.Fatalf("ping: %v", err)
	}

	schema := fmt.Sprintf("kingfisher_it_%d", time.Now().UnixNano())
	exec := func(query string) {
		t.Helper()
		if _, err := control.ExecContext(ctx, query); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	exec("CREATE DATABASE `" + schema + "`")
	t.Cleanup(func() { exec("DROP DATABASE `" + schema + "`") })
	exec("CREATE TABLE `" + schema + "`.users (id INT PRIMARY KEY, " +
		"name VARCHAR(50) NOT NULL COMMENT 'display name', created_at DATETIME NULL)")
	exec("CREATE TABLE `" + schema + "`.orders (id INT PRIMARY KEY, user_id INT NOT NULL, " +
		"CONSTRAINT fk_orders_user FOREIGN KEY (user_id) REFERENCES `" + schema + "`.users(id))")
	exec("CREATE VIEW `" + schema + "`.v_users AS SELECT id, name FROM `" + schema + "`.users")

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	t.Run("schemas", func(t *testing.T) {
		schemas, err := conn.Schemas(ctx)
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, s := range schemas {
			if s.Name == schema {
				found = true
			}
		}
		if !found {
			t.Fatalf("schema %s not listed (%d schemas)", schema, len(schemas))
		}
	})

	t.Run("tables", func(t *testing.T) {
		tables, err := conn.Tables(ctx, schema)
		if err != nil {
			t.Fatal(err)
		}
		kinds := map[string]string{}
		for _, table := range tables {
			kinds[table.Name] = string(table.Kind)
		}
		if kinds["users"] != "table" || kinds["orders"] != "table" || kinds["v_users"] != "view" {
			t.Fatalf("table kinds wrong: %v", kinds)
		}
	})

	t.Run("columns", func(t *testing.T) {
		columns, err := conn.Columns(ctx, schema, "users")
		if err != nil {
			t.Fatal(err)
		}
		if len(columns) != 3 {
			t.Fatalf("want 3 columns, got %d", len(columns))
		}
		id, name, createdAt := columns[0], columns[1], columns[2]
		if id.Name != "id" || !id.IsPrimary || id.Nullable || id.Comment != "" {
			t.Fatalf("id column wrong: %+v", id)
		}
		if name.Name != "name" || name.Nullable || name.Comment != "display name" {
			t.Fatalf("name column wrong: %+v", name)
		}
		if createdAt.Name != "created_at" || !createdAt.Nullable || createdAt.Type != "datetime" {
			t.Fatalf("created_at column wrong: %+v", createdAt)
		}
	})

	t.Run("foreign_keys", func(t *testing.T) {
		foreignKeys, err := conn.ForeignKeys(ctx, schema, "orders")
		if err != nil {
			t.Fatal(err)
		}
		if len(foreignKeys) != 1 {
			t.Fatalf("want 1 fk, got %d", len(foreignKeys))
		}
		fk := foreignKeys[0]
		if fk.Name != "fk_orders_user" || fk.Table != "orders" || fk.Column != "user_id" ||
			fk.RefTable != "users" || fk.RefColumn != "id" || fk.RefSchema != schema {
			t.Fatalf("fk wrong: %+v", fk)
		}

		none, err := conn.ForeignKeys(ctx, schema, "users")
		if err != nil {
			t.Fatal(err)
		}
		if len(none) != 0 {
			t.Fatalf("users must have no fks, got %d", len(none))
		}
	})
}
