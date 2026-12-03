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

// TestStructureIndexKitchenSinkIntegration verifies the index grid
// against a real MySQL 8.x server: the untouched echo of every index
// family (FULLTEXT/SPATIAL/HASH/prefix/expression/invisible/commented)
// plans zero statements, and explicit edits survive apply with their
// definitions whole. Judgment pinned to MySQL 8.x: functional key
// parts need 8.0.13+; the 5.7/MariaDB false negatives fall under the
// ROADMAP's registered acceptance debt.
func TestStructureIndexKitchenSinkIntegration(t *testing.T) {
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

	schema := fmt.Sprintf("kingfisher_it_%d", time.Now().UnixNano())
	exec := func(query string) {
		t.Helper()
		if _, err := control.ExecContext(ctx, query); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	exec("CREATE DATABASE `" + schema + "`")
	t.Cleanup(func() { exec("DROP DATABASE `" + schema + "`") })
	exec("CREATE TABLE `" + schema + "`.sink (" +
		"id INT PRIMARY KEY, " +
		"doc TEXT NOT NULL, " +
		"loc POINT NOT NULL SRID 0, " +
		"mem INT NOT NULL, " +
		"label VARCHAR(50) NOT NULL, " +
		"num INT NOT NULL, " +
		"FULLTEXT KEY ft_doc (doc), " +
		"SPATIAL KEY sp_loc (loc), " +
		"KEY k_mem (mem) USING HASH, " +
		"KEY k_label (label(10)) COMMENT 'first wording' INVISIBLE, " +
		"KEY k_expr ((num * 2))) ENGINE=InnoDB")
	exec("INSERT INTO `" + schema + "`.sink (id, doc, loc, mem, label, num) VALUES " +
		"(1, 'the word', ST_GeomFromText('POINT(1 1)'), 7, 'row', 3)")

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	showCreate := func() string {
		t.Helper()
		var create string
		if err := control.QueryRowContext(ctx,
			"SHOW CREATE TABLE `"+schema+"`.`sink`").Scan(new(sql.NullString), &create); err != nil {
			t.Fatalf("show create: %v", err)
		}
		return create
	}
	liveIndexes := func() []domain.IndexMeta {
		t.Helper()
		info, err := conn.TableInfo(ctx, schema, "sink")
		if err != nil {
			t.Fatal(err)
		}
		return info.Indexes
	}
	// columnEcho stages every live column in the untouched wire form —
	// the real client's draftPayload always carries the full columns
	// array, and the empty alternative means whole-grid drops.
	columnEcho := func() []domain.StructureColumn {
		t.Helper()
		columns, err := conn.Columns(ctx, schema, "sink")
		if err != nil {
			t.Fatal(err)
		}
		rows := make([]domain.StructureColumn, 0, len(columns))
		for _, column := range columns {
			rows = append(rows, domain.StructureColumn{
				Origin: column.Name, Name: column.Name, Type: column.Type,
				Nullable: column.Nullable, Default: column.Default, Comment: column.Comment,
				Primary: column.IsPrimary,
				Charset: column.Charset, Collation: column.Collation,
			})
		}
		return rows
	}
	indexByName := func(metas []domain.IndexMeta, name string) (domain.IndexMeta, bool) {
		for _, meta := range metas {
			if meta.Name == name {
				return meta, true
			}
		}
		return domain.IndexMeta{}, false
	}
	// indexDraft stages every live index in the wire's untouched echo
	// form: origin + name, empty kind, nil unique, nil parts, empty
	// invisible, nil comment — each spells "carry the live value".
	indexEcho := func() []domain.StructureIndex {
		t.Helper()
		metas := liveIndexes()
		rows := make([]domain.StructureIndex, 0, len(metas))
		for _, meta := range metas {
			if meta.Name == "PRIMARY" {
				continue // PRIMARY is the columns grid's key marks
			}
			rows = append(rows, domain.StructureIndex{Origin: meta.Name, Name: meta.Name})
		}
		return rows
	}

	t.Run("echo_plans_zero_statements_across_index_families", func(t *testing.T) {
		metas := liveIndexes()
		for _, family := range []string{"ft_doc", "sp_loc", "k_mem", "k_label", "k_expr"} {
			meta, ok := indexByName(metas, family)
			if !ok {
				t.Fatalf("live read lost the %s index: %+v", family, metas)
			}
			_ = meta
		}
		plan, err := conn.PlanStructureChange(ctx, schema, "sink",
			domain.StructureDraft{Columns: columnEcho(), Indexes: indexEcho()})
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 0 {
			for _, statement := range plan.Statements {
				t.Logf("phantom index statement: %s", statement.Sql)
			}
			t.Fatalf("an untouched echo over every index family must plan zero statements, got %d",
				len(plan.Statements))
		}
	})

	t.Run("edits_apply_with_definitions_whole", func(t *testing.T) {
		rows := indexEcho()
		for index := range rows {
			switch rows[index].Origin {
			case "ft_doc":
				rows[index].Comment = ptrString("search wording") // the pointer form stages a comment edit
			case "k_label":
				rows[index].Invisible = "off" // the wire's three-state off word stages the attribute away
			case "k_expr":
				rows[index].Name = "k_expr_v2" // a rename plans as RENAME INDEX
			}
		}
		plan, err := conn.PlanStructureChange(ctx, schema, "sink",
			domain.StructureDraft{Columns: columnEcho(), Indexes: rows})
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) == 0 {
			t.Fatal("three edited indexes must plan statements")
		}
		sqlText := plan.Statements[0].Sql
		for _, want := range []string{
			"COMMENT 'search wording'", "k_expr_v2",
		} {
			if !strings.Contains(sqlText, want) {
				t.Fatalf("the merged ALTER must carry %q:\n%s", want, sqlText)
			}
		}

		result, err := conn.ApplyStructureChange(ctx, schema, "sink",
			domain.StructureDraft{Columns: columnEcho(), Indexes: rows}, plan.ConfirmHash)
		if err != nil {
			t.Fatal(err)
		}
		if result.Applied != len(plan.Statements) {
			for _, status := range result.Statuses {
				if status.Error != nil {
					t.Logf("statement %d %s: %v", status.Index, status.Status, status.Error.Params["reason"])
				}
			}
			t.Fatalf("applied=%d of %d: %+v", result.Applied, len(plan.Statements), result.Statuses)
		}
		create := showCreate()
		for _, want := range []string{
			"COMMENT 'search wording'", "`k_expr_v2`",
		} {
			if !strings.Contains(create, want) {
				t.Fatalf("create table lost %q:\n%s", want, create)
			}
		}
		// INVISIBLE staged off: the attribute must be gone from the line.
		for _, line := range strings.Split(create, "\n") {
			if strings.Contains(line, "`k_label`") && strings.Contains(line, "INVISIBLE") {
				t.Fatalf("k_label must read visible after the staged none:\n%s", create)
			}
		}
	})
}

// TestStructureForeignKeyApplyIntegration verifies the FK grid's apply
// channel against a real server: a clean add-then-edit run, and the
// three refusal codes the unit fixtures cannot prove against a live
// catalog (reference_table_missing, reference_column_missing, and the
// schema-scoped constraint_name_exists).
func TestStructureForeignKeyApplyIntegration(t *testing.T) {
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

	schema := fmt.Sprintf("kingfisher_it_%d", time.Now().UnixNano())
	exec := func(query string) {
		t.Helper()
		if _, err := control.ExecContext(ctx, query); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	exec("CREATE DATABASE `" + schema + "`")
	t.Cleanup(func() { exec("DROP DATABASE `" + schema + "`") })
	exec("CREATE TABLE `" + schema + "`.customers (" +
		"id INT PRIMARY KEY, name VARCHAR(50) NOT NULL)")
	exec("CREATE TABLE `" + schema + "`.orders (" +
		"id INT PRIMARY KEY, customer_id INT NULL, flag INT NOT NULL)")

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	// columnEcho stages orders' live columns in the untouched wire
	// form — the real client always carries the full columns array
	// (the empty alternative means whole-grid drops).
	columnEcho := func() []domain.StructureColumn {
		columns, err := conn.Columns(ctx, schema, "orders")
		if err != nil {
			t.Fatal(err)
		}
		rows := make([]domain.StructureColumn, 0, len(columns))
		for _, column := range columns {
			rows = append(rows, domain.StructureColumn{
				Origin: column.Name, Name: column.Name, Type: column.Type,
				Nullable: column.Nullable, Default: column.Default, Comment: column.Comment,
				Primary: column.IsPrimary,
				Charset: column.Charset, Collation: column.Collation,
			})
		}
		return rows
	}

	t.Run("add_then_edit_applies_clean", func(t *testing.T) {
		rows := []domain.StructureForeignKey{{
			Name: "fk_customer", Columns: []string{"customer_id"},
			RefTable: "customers", RefColumns: []string{"id"},
			OnUpdate: "cascade", OnDelete: "set null",
		}}
		plan, err := conn.PlanStructureChange(ctx, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), ForeignKeys: rows})
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 1 || plan.Statements[0].Tier != domain.StructureTierRebuild {
			t.Fatalf("an fk add must plan one rebuild statement: %+v", plan.Statements)
		}
		result, err := conn.ApplyStructureChange(ctx, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), ForeignKeys: rows}, plan.ConfirmHash)
		if err != nil || result.Applied != 1 {
			t.Fatalf("apply: %v %+v", err, result)
		}

		// The constraint's live read round-trips the server's own words.
		info, err := conn.TableInfo(ctx, schema, "orders")
		if err != nil {
			t.Fatal(err)
		}
		if len(info.ForeignKeys) != 1 {
			t.Fatalf("live fk read: %+v", info.ForeignKeys)
		}
		live := info.ForeignKeys[0]
		if live.Name != "fk_customer" || live.OnUpdate != "CASCADE" || live.OnDelete != "SET NULL" {
			t.Fatalf("the constraint landed wrong: %+v", live)
		}

		// The untouched echo of the applied constraint must plan zero.
		echo := domain.StructureForeignKey{
			Origin: live.Name, Name: live.Name,
			Columns: live.Columns, RefTable: live.RefTable, RefColumns: live.RefColumns,
			OnUpdate: wireActionWord(live.OnUpdate), OnDelete: wireActionWord(live.OnDelete),
		}
		echoPlan, err := conn.PlanStructureChange(ctx, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), ForeignKeys: []domain.StructureForeignKey{echo}})
		if err != nil {
			t.Fatal(err)
		}
		if len(echoPlan.Statements) != 0 {
			t.Fatalf("an untouched fk echo must plan zero statements: %+v", echoPlan.Statements)
		}

		// A staged action edit with a rename applies too (DROP old ADD
		// new, one legal ALTER). A same-name action edit is a known
		// server refusal (1826 — one ALTER cannot DROP and re-ADD a
		// constraint of the same name); the registry carries the
		// finding, and the channel fix follows its own ruling.
		edited := echo
		edited.OnUpdate = "restrict"
		edited.Name = "fk_customer_v2"
		editedPlan, err := conn.PlanStructureChange(ctx, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), ForeignKeys: []domain.StructureForeignKey{edited}})
		if err != nil {
			t.Fatal(err)
		}
		editedResult, err := conn.ApplyStructureChange(ctx, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), ForeignKeys: []domain.StructureForeignKey{edited}}, editedPlan.ConfirmHash)
		if err != nil || editedResult.Applied != len(editedPlan.Statements) {
			for _, status := range editedResult.Statuses {
				if status.Error != nil {
					t.Logf("edited statement %d failed: %v", status.Index, status.Error.Params["reason"])
				}
			}
			t.Fatalf("edited apply: %v %+v", err, editedResult)
		}
	})

	t.Run("refuses_reference_table_missing", func(t *testing.T) {
		rows := []domain.StructureForeignKey{{
			Name: "fk_missing_table", Columns: []string{"customer_id"},
			RefTable: "no_such_table", RefColumns: []string{"id"},
		}}
		_, err := conn.PlanStructureChange(ctx, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), ForeignKeys: rows})
		if !isReason(err, domain.ErrCodeStructurePlanConflict, domain.StructureReasonReferenceTableMissing) {
			t.Fatalf("want reference_table_missing, got %v", err)
		}
	})

	t.Run("refuses_reference_column_missing", func(t *testing.T) {
		rows := []domain.StructureForeignKey{{
			Name: "fk_missing_column", Columns: []string{"customer_id"},
			RefTable: "customers", RefColumns: []string{"no_such_column"},
		}}
		_, err := conn.PlanStructureChange(ctx, schema, "orders",
			domain.StructureDraft{Columns: columnEcho(), ForeignKeys: rows})
		if !isReason(err, domain.ErrCodeStructurePlanConflict, domain.StructureReasonReferenceColumnMissing) {
			t.Fatalf("want reference_column_missing, got %v", err)
		}
	})

	t.Run("refuses_schema_scoped_name_exists", func(t *testing.T) {
		// A constraint name held by any table of the schema refuses a
		// second table's ADD of the same name (self-contained: the
		// collision target is created here, not inherited from the
		// earlier subtest's renames).
		exec("ALTER TABLE `" + schema + "`.orders ADD CONSTRAINT fk_collide " +
			"FOREIGN KEY (customer_id) REFERENCES customers (id)")
		exec("CREATE TABLE `" + schema + "`.notes (" +
			"id INT PRIMARY KEY, customer_id INT NULL)")
		notesEcho := func() []domain.StructureColumn {
			columns, err := conn.Columns(ctx, schema, "notes")
			if err != nil {
				t.Fatal(err)
			}
			echos := make([]domain.StructureColumn, 0, len(columns))
			for _, column := range columns {
				echos = append(echos, domain.StructureColumn{
					Origin: column.Name, Name: column.Name, Type: column.Type,
					Nullable: column.Nullable, Default: column.Default, Comment: column.Comment,
					Primary: column.IsPrimary,
					Charset: column.Charset, Collation: column.Collation,
				})
			}
			return echos
		}
		rows := []domain.StructureForeignKey{{
			Name: "fk_collide", Columns: []string{"customer_id"},
			RefTable: "customers", RefColumns: []string{"id"},
		}}
		_, err := conn.PlanStructureChange(ctx, schema, "notes",
			domain.StructureDraft{Columns: notesEcho(), ForeignKeys: rows})
		if !isReason(err, domain.ErrCodeStructurePlanConflict, domain.StructureReasonConstraintNameExists) {
			t.Fatalf("want constraint_name_exists, got %v", err)
		}
	})
}

// isReason reports whether the coded error carries the plan code and
// the reason_code param the registry names.
func isReason(err error, code, reason string) bool {
	wireErr, ok := err.(*domain.Error)
	if !ok || wireErr.Code != code {
		return false
	}
	value, _ := wireErr.Params["reason_code"].(string)
	return value == reason
}

func ptrString(value string) *string { return &value }

// wireActionWord maps the server's action word to the wire's
// lowercase spelling (CASCADE → cascade); NO ACTION and RESTRICT are
// the same behavior, and the wire's no-action word carries either.
func wireActionWord(serverWord string) string {
	switch serverWord {
	case "CASCADE":
		return "cascade"
	case "SET NULL":
		return "set null"
	case "RESTRICT", "NO ACTION":
		return "no action"
	}
	return ""
}
