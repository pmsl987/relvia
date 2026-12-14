package mysql

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	_ "github.com/go-sql-driver/mysql"

	"github.com/ykan821/kingfisher/internal/domain"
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
		"name VARCHAR(50) NOT NULL COMMENT 'display name', created_at DATETIME NULL, " +
		"nick VARCHAR(20) DEFAULT NULL, role VARCHAR(20) NOT NULL DEFAULT 'user', " +
		"UNIQUE KEY uq_users_name (name, created_at))")
	exec("CREATE TABLE `" + schema + "`.orders (id INT PRIMARY KEY, user_id INT NOT NULL, " +
		"seq BIGINT NOT NULL AUTO_INCREMENT, KEY idx_orders_seq (seq), " +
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

	// The instance-wide name listing carries the same kinds as the
	// per-schema read: every fixture object must appear with its kind.
	t.Run("table_names", func(t *testing.T) {
		names, err := conn.TableNames(ctx)
		if err != nil {
			t.Fatal(err)
		}
		kinds := map[string]domain.TableKind{}
		for _, entry := range names {
			if entry.Schema == schema {
				kinds[entry.Name] = entry.Kind
			}
		}
		if kinds["users"] != domain.TableKindTable || kinds["orders"] != domain.TableKindTable ||
			kinds["v_users"] != domain.TableKindView {
			t.Fatalf("name listing kinds wrong: %v", kinds)
		}
	})

	t.Run("columns", func(t *testing.T) {
		columns, err := conn.Columns(ctx, schema, "users")
		if err != nil {
			t.Fatal(err)
		}
		if len(columns) != 5 {
			t.Fatalf("want 5 columns, got %d", len(columns))
		}
		id, name, createdAt, nick, role := columns[0], columns[1], columns[2], columns[3], columns[4]
		if id.Name != "id" || !id.IsPrimary || id.Nullable || id.Comment != "" {
			t.Fatalf("id column wrong: %+v", id)
		}
		// The server's column-level index projection: the PK member
		// carries PRI; a composite unique index reports its leading
		// column as MUL (the pair is unique, the leading value alone
		// may repeat — UNI is the single-column unique mark).
		if id.ColumnKey != "PRI" || name.ColumnKey != "MUL" || createdAt.ColumnKey != "" {
			t.Fatalf("column key projection wrong: id=%q name=%q created_at=%q",
				id.ColumnKey, name.ColumnKey, createdAt.ColumnKey)
		}
		// A bare NOT NULL PK with no default: the insert block's
		// required flag.
		if id.Default != nil || !id.InsertRequired {
			t.Fatalf("id must be insert-required without a default: %+v", id)
		}
		if name.Name != "name" || name.Nullable || name.Comment != "display name" {
			t.Fatalf("name column wrong: %+v", name)
		}
		if name.Default != nil || !name.InsertRequired {
			t.Fatalf("name must be insert-required without a default: %+v", name)
		}
		if createdAt.Name != "created_at" || !createdAt.Nullable || createdAt.Type != "datetime" {
			t.Fatalf("created_at column wrong: %+v", createdAt)
		}
		if createdAt.Default != nil || createdAt.InsertRequired {
			t.Fatalf("nullable created_at must not be required: %+v", createdAt)
		}
		// 8.x reports an explicit DEFAULT NULL as database NULL (5.7
		// spelled it "NULL"); either way the column is not required.
		if nick.Name != "nick" || (nick.Default != nil && *nick.Default != "NULL") || nick.InsertRequired {
			t.Fatalf("DEFAULT NULL column must not be required: %+v", nick)
		}
		if role.Name != "role" || role.Default == nil || *role.Default != "user" || role.InsertRequired {
			t.Fatalf("declared default must surface verbatim: %+v", role)
		}

		orders, err := conn.Columns(ctx, schema, "orders")
		if err != nil {
			t.Fatal(err)
		}
		var seq *domain.ColumnMeta
		for i := range orders {
			if orders[i].Name == "seq" {
				seq = &orders[i]
			}
		}
		if seq == nil || seq.Default != nil || seq.InsertRequired {
			t.Fatalf("auto_increment must be exempt from insert-required: %+v", seq)
		}
		if seq.ColumnKey != "MUL" {
			t.Fatalf("plain index leading column must carry MUL: %+v", seq)
		}
	})

	t.Run("table_info", func(t *testing.T) {
		users, err := conn.TableInfo(ctx, schema, "users")
		if err != nil {
			t.Fatal(err)
		}
		propertyOf := func(properties []domain.Property, name string) *domain.Property {
			for i := range properties {
				if properties[i].Name == name {
					return &properties[i]
				}
			}
			return nil
		}
		if users.Kind != domain.TableKindTable {
			t.Fatalf("users kind wrong: %+v", users)
		}
		for _, property := range users.Properties {
			if property.Value == "" {
				t.Fatalf("empty property survived the filter: %+v", property)
			}
		}
		engine := propertyOf(users.Properties, "Engine")
		if engine == nil || engine.Value != "InnoDB" {
			t.Fatalf("Engine property wrong: %+v", users.Properties)
		}
		if propertyOf(users.Properties, "Kind") == nil ||
			propertyOf(users.Properties, "Row format") == nil ||
			propertyOf(users.Properties, "Collation") == nil ||
			propertyOf(users.Properties, "Create time") == nil {
			t.Fatalf("expected stats missing: %+v", users.Properties)
		}
		if propertyOf(users.Properties, "Auto increment") != nil {
			t.Fatalf("empty Auto increment must drop: %+v", users.Properties)
		}

		indexOf := func(indexes []domain.IndexMeta, name string) *domain.IndexMeta {
			for i := range indexes {
				if indexes[i].Name == name {
					return &indexes[i]
				}
			}
			return nil
		}
		if len(users.Indexes) != 2 {
			t.Fatalf("want 2 indexes on users, got %d: %+v", len(users.Indexes), users.Indexes)
		}
		primary := indexOf(users.Indexes, "PRIMARY")
		if primary == nil || !primary.Unique || primary.Kind != "BTREE" ||
			len(primary.Columns) != 1 || primary.Columns[0] != "id" {
			t.Fatalf("PRIMARY wrong: %+v", primary)
		}
		unique := indexOf(users.Indexes, "uq_users_name")
		if unique == nil || !unique.Unique || len(unique.Columns) != 2 ||
			unique.Columns[0] != "name" || unique.Columns[1] != "created_at" {
			t.Fatalf("composite unique wrong: %+v", unique)
		}

		orders, err := conn.TableInfo(ctx, schema, "orders")
		if err != nil {
			t.Fatal(err)
		}
		fkIndex := indexOf(orders.Indexes, "fk_orders_user")
		if fkIndex == nil || fkIndex.Unique || len(fkIndex.Columns) != 1 ||
			fkIndex.Columns[0] != "user_id" {
			t.Fatalf("fk index wrong: %+v", fkIndex)
		}

		// The foreign key aggregates come with the same read: the
		// constraint with its member column and both actions in the
		// server's words.
		if len(orders.ForeignKeys) != 1 {
			t.Fatalf("want 1 foreign key on orders, got %d: %+v", len(orders.ForeignKeys), orders.ForeignKeys)
		}
		constraint := orders.ForeignKeys[0]
		if constraint.Name != "fk_orders_user" ||
			len(constraint.Columns) != 1 || constraint.Columns[0] != "user_id" ||
			constraint.RefTable != "users" ||
			len(constraint.RefColumns) != 1 || constraint.RefColumns[0] != "id" {
			t.Fatalf("fk aggregate wrong: %+v", constraint)
		}
		if constraint.OnUpdate != "NO ACTION" || constraint.OnDelete != "NO ACTION" {
			t.Fatalf("fk actions wrong: %+v", constraint)
		}

		view, err := conn.TableInfo(ctx, schema, "v_users")
		if err != nil {
			t.Fatal(err)
		}
		if view.Kind != domain.TableKindView || propertyOf(view.Properties, "Engine") != nil ||
			len(view.Indexes) != 0 {
			t.Fatalf("view wrong: %+v", view)
		}

		if _, err := conn.TableInfo(ctx, schema, "missing"); err == nil {
			t.Fatal("missing table must error")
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

	// The plan-level contract: a rename shares the pair's ALTER, the
	// actions spell out, the drop comes before the column drop, and
	// the adds emit in name order.
	t.Run("foreign_key_plan", func(t *testing.T) {
		draft := domain.StructureDraft{
			// The columns grid is whole-grid too: every current column is
			// present, and the rename edits its row in place.
			Columns: []domain.StructureColumn{
				{Origin: "id", Name: "id", Type: "int", Nullable: false, Primary: true},
				{Origin: "user_id", Name: "member_id", Type: "int", Nullable: false},
				{Origin: "seq", Name: "seq", Type: "bigint", Nullable: false},
			},
			ForeignKeys: []domain.StructureForeignKey{
				{Origin: "", Name: "zz_new_fk", Columns: []string{"user_id"}, RefTable: "users", RefColumns: []string{"id"}},
				{Origin: "fk_orders_user", Name: "fk_orders_member", Columns: []string{"user_id"}, RefTable: "users", RefColumns: []string{"id"}, OnDelete: "cascade"},
			},
		}
		plan, err := planFromCurrent(ctx, conn, schema, "orders", draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 1 {
			t.Fatalf("want one ALTER, got %d: %+v", len(plan.Statements), plan.Statements)
		}
		sqlText := plan.Statements[0].Sql
		for _, want := range []string{
			"DROP FOREIGN KEY `fk_orders_user`",
			"ADD CONSTRAINT `fk_orders_member`",
			"REFERENCES `users` (`id`) ON UPDATE NO ACTION ON DELETE CASCADE",
			"ADD CONSTRAINT `zz_new_fk`",
			"CHANGE COLUMN `user_id` `member_id`",
		} {
			if !strings.Contains(sqlText, want) {
				t.Fatalf("statement %q misses %q", sqlText, want)
			}
		}
		dropFk := strings.Index(sqlText, "DROP FOREIGN KEY")
		addFk := strings.Index(sqlText, "ADD CONSTRAINT `fk_orders_member`")
		changeColumn := strings.Index(sqlText, "CHANGE COLUMN")
		zz := strings.Index(sqlText, "`zz_new_fk`")
		if !(dropFk < changeColumn && changeColumn < addFk && addFk < zz) {
			t.Fatalf("clauses ordered wrong (dropFk %d, changeColumn %d, addFk %d, zz %d): %s",
				dropFk, changeColumn, addFk, zz, sqlText)
		}
		if plan.Statements[0].Tier != domain.StructureTierRebuild {
			t.Fatalf("an add foreign key is a rebuild: %+v", plan.Statements[0])
		}
	})
}

// TestTableInfoFreshAutoIncrement pins the table-info read against the
// 8.0 dynamic-statistics cache: the counter moves with every insert,
// and the cache keeps serving the value computed at priming time, so
// only a live read tracks the table.
func TestTableInfoFreshAutoIncrement(t *testing.T) {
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

	schema := fmt.Sprintf("kingfisher_it_%d", time.Now().UnixNano())
	exec := func(query string) {
		t.Helper()
		if _, err := control.ExecContext(ctx, query); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	exec("CREATE DATABASE `" + schema + "`")
	t.Cleanup(func() { exec("DROP DATABASE `" + schema + "`") })
	exec("CREATE TABLE `" + schema + "`.counter (id BIGINT PRIMARY KEY AUTO_INCREMENT)")
	// A bare table's counter reads NULL in information_schema, and a
	// NULL drops out of the properties — seed a row so the counter
	// exists.
	exec("INSERT INTO `" + schema + "`.counter (id) VALUES (1)")

	// Precondition self-check: one raw session proves this server
	// serves cached counter values at all — primed at 2, the insert to
	// 3 stays hidden behind the cache. A server without the cache has
	// no subject here.
	session, err := control.Conn(ctx)
	if err != nil {
		t.Fatalf("take control session: %v", err)
	}
	defer session.Close()
	primed := func() string {
		t.Helper()
		var value sql.NullString
		if err := session.QueryRowContext(ctx,
			"SELECT auto_increment FROM information_schema.tables WHERE table_schema = ? AND table_name = 'counter'",
			schema).Scan(&value); err != nil {
			t.Fatalf("read counter: %v", err)
		}
		return value.String
	}
	if got := primed(); got != "2" {
		t.Fatalf("primed counter wrong: got %q, want 2", got)
	}
	exec("INSERT INTO `" + schema + "`.counter (id) VALUES (2)")
	if got := primed(); got == "3" {
		t.Skip("server serves no cached dynamic stats — nothing to pin")
	}

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	readCounter := func() string {
		t.Helper()
		info, err := conn.TableInfo(ctx, schema, "counter")
		if err != nil {
			t.Fatal(err)
		}
		for _, property := range info.Properties {
			if property.Name == "Auto increment" {
				return property.Value
			}
		}
		t.Fatal("Auto increment property absent — the read served nothing")
		return ""
	}
	// Warm every pooled session: the priming read caches on whichever
	// connection carries it, and database/sql keeps at most two idle
	// sessions — four reads cover each more than once. Without this,
	// the assert read can land on a cold session and pass for the
	// wrong reason.
	for range 4 {
		if got := readCounter(); got != "3" {
			t.Fatalf("primed counter wrong: got %q, want 3", got)
		}
	}
	exec("INSERT INTO `" + schema + "`.counter (id) VALUES (3)")
	if got := readCounter(); got != "4" {
		t.Fatalf("stale counter after insert: got %q, want 4", got)
	}
}
