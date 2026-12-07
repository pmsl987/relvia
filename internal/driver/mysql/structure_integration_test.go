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

// TestStructureIntegration verifies plan and apply against a real
// MySQL server: the full-definition carry-over on a real table, the
// drift guard, and the apply channel's stop-on-failure reporting. Set
// KF_TEST_MYSQL_DSN to run.
func TestStructureIntegration(t *testing.T) {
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
	exec("CREATE TABLE `" + schema + "`.items (" +
		"id INT PRIMARY KEY, " +
		"seq BIGINT NOT NULL AUTO_INCREMENT, " +
		"label VARCHAR(50) COLLATE utf8mb4_general_ci NOT NULL COMMENT 'wording', " +
		"code VARCHAR(10) NULL, " +
		"KEY k_items_seq (seq))")
	exec("INSERT INTO `" + schema + "`.items (id, seq, label, code) VALUES " +
		"(1, 1, 'short', 'abc'), (2, 2, 'a very long label indeed', 'x')")
	exec("CREATE VIEW `" + schema + "`.v_items AS SELECT id FROM `" + schema + "`.items")

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	showCreate := func() string {
		t.Helper()
		var create string
		if err := control.QueryRowContext(ctx,
			"SHOW CREATE TABLE `"+schema+"`.`items`").Scan(new(sql.NullString), &create); err != nil {
			t.Fatalf("show create: %v", err)
		}
		return create
	}

	draftOf := func() domain.StructureDraft {
		// Read the current columns through the driver's own projection and
		// re-derive the wire draft from them: origin = current name, the
		// five attributes echoing the current values, the rare attributes
		// in their untouched echo states.
		columns, err := conn.Columns(ctx, schema, "items")
		if err != nil {
			t.Fatal(err)
		}
		keyRows, err := conn.db.QueryContext(ctx, `
			SELECT column_name FROM information_schema.statistics
			WHERE table_schema = ? AND table_name = ? AND index_name = 'PRIMARY'
			ORDER BY seq_in_index`, schema, "items")
		if err != nil {
			t.Fatal(err)
		}
		keyMember := make(map[string]bool)
		for keyRows.Next() {
			var name string
			if err := keyRows.Scan(&name); err != nil {
				t.Fatal(err)
			}
			keyMember[name] = true
		}
		keyRows.Close()
		draft := domain.StructureDraft{}
		for _, column := range columns {
			autoIncrement := ""
			if strings.Contains(column.Extra, "auto_increment") {
				autoIncrement = "on"
			}
			invisible := ""
			if strings.Contains(column.Extra, "INVISIBLE") {
				invisible = "on"
			}
			onUpdate := ""
			if marker := strings.Index(column.Extra, "on update "); marker >= 0 {
				onUpdate = strings.TrimSpace(column.Extra[marker+len("on update "):])
			}
			draft.Columns = append(draft.Columns, domain.StructureColumn{
				Origin: column.Name, Name: column.Name, Type: column.Type,
				Nullable: column.Nullable, Default: column.Default, Comment: column.Comment,
				Primary:       keyMember[column.Name],
				AutoIncrement: autoIncrement, OnUpdate: onUpdate,
				Charset: column.Charset, Collation: column.Collation,
				Invisible: invisible,
			})
		}
		return draft
	}
	columnByName := func(draft domain.StructureDraft, name string) *domain.StructureColumn {
		for index := range draft.Columns {
			if draft.Columns[index].Origin == name {
				return &draft.Columns[index]
			}
		}
		return nil
	}

	t.Run("plan_carries_full_definitions", func(t *testing.T) {
		draft := draftOf()
		// Edit the auto_increment column's comment and narrow a varchar
		// that holds an over-length row.
		columnByName(draft, "seq").Comment = "the counter"
		columnByName(draft, "label").Type = "varchar(10)"

		plan, err := planFromCurrent(ctx, conn, schema, "items", draft)
		if err != nil {
			t.Fatal(err)
		}
		if plan.WorstTier != domain.StructureTierDataLoss {
			t.Fatalf("worst tier = %q", plan.WorstTier)
		}
		if len(plan.Statements) != 1 {
			t.Fatalf("want one merged ALTER, got %d: %+v", len(plan.Statements), plan.Statements)
		}
		sqlText := plan.Statements[0].Sql
		// The carry-over under test: an unrelated comment edit must not
		// lose AUTO_INCREMENT; a narrowing must keep the collation. Both
		// clauses share the one merged ALTER.
		if !strings.Contains(sqlText, "AUTO_INCREMENT") ||
			!strings.Contains(sqlText, "COMMENT 'the counter'") {
			t.Fatalf("seq's carry incomplete:\n%s", sqlText)
		}
		if !strings.Contains(sqlText, "COLLATE utf8mb4_general_ci") ||
			!strings.Contains(sqlText, "varchar(10)") {
			t.Fatalf("label's carry incomplete:\n%s", sqlText)
		}
	})

	t.Run("read_rejects_views", func(t *testing.T) {
		_, err := conn.ReadStructureSnapshot(ctx, schema, "v_items")
		if !isCode(err, domain.ErrCodeStructurePlanFailed) {
			t.Fatalf("view read must fail, got %v", err)
		}
		if reasonCodeOf(t, err) != domain.StructureReasonNotBaseTable {
			t.Fatalf("view read must name not_base_table, got %v", err)
		}
	})

	t.Run("apply_refuses_a_stale_hash", func(t *testing.T) {
		draft := draftOf()
		columnByName(draft, "label").Comment = "first wording"
		snapshot, err := conn.ReadStructureSnapshot(ctx, schema, "items")
		if err != nil {
			t.Fatal(err)
		}
		plan, err := conn.PlanStructureChange(ctx, snapshot, draft)
		if err != nil {
			t.Fatal(err)
		}
		// The draft moves after the review: the edited draft replans to
		// other statements, and the reviewed plan's hash must refuse.
		edited := draftOf()
		columnByName(edited, "label").Comment = "second wording"

		_, err = conn.ApplyStructureChange(ctx, snapshot, edited, plan.ConfirmHash)
		if !isCode(err, domain.ErrCodeStructureDrifted) {
			t.Fatalf("a hash from the reviewed draft must refuse the edited one, got %v", err)
		}
		// The refusal must not have applied anything.
		create := showCreate()
		if strings.Contains(create, "first wording") || strings.Contains(create, "second wording") {
			t.Fatal("drifted apply leaked a statement")
		}
	})

	t.Run("apply_stops_at_first_failure", func(t *testing.T) {
		draft := draftOf()
		// The merged ALTER either applies whole or refuses whole: the
		// comment edit and the narrowing share one statement, and the
		// strict-mode server rejects the narrowing — so the run reports
		// one failed statement carrying the server's code, and nothing
		// applies (the single-statement atomicity the one-ALTER channel
		// bought on purpose).
		columnByName(draft, "seq").Comment = "counter one"
		columnByName(draft, "label").Type = "varchar(10)"
		plan, err := planFromCurrent(ctx, conn, schema, "items", draft)
		if err != nil {
			t.Fatal(err)
		}

		result, err := applyFromCurrent(ctx, conn, schema, "items", draft, plan.ConfirmHash)
		if err != nil {
			t.Fatal(err)
		}
		if len(result.Statuses) != 1 || result.Statuses[0].Status != domain.StructureStatusFailed {
			t.Fatalf("result: applied=%d statuses=%+v", result.Applied, result.Statuses)
		}
		failed := result.Statuses[0]
		if failed.Error == nil || failed.Error.Params["err_code"] == nil {
			t.Fatalf("failed statement must carry the server code: %+v", failed)
		}
		create := showCreate()
		if strings.Contains(create, "counter one") || strings.Contains(create, "`label` varchar(10)") {
			t.Fatal("a failed merged ALTER must land nothing")
		}
	})

	t.Run("apply_roundtrip", func(t *testing.T) {
		draft := draftOf()
		// Rename, edit a comment, add a column, drop a column, and set
		// the table comment — one clean run, then verify the survivor.
		columnByName(draft, "code").Name = "slug"
		columnByName(draft, "label").Comment = "reworded"
		draft.Columns = append(draft.Columns, domain.StructureColumn{
			Name: "note", Type: "varchar(30)", Nullable: true,
		})
		draft.Columns = removeDraftColumn(draft.Columns, "seq")
		tableComment := "the items table"
		draft.TableComment = &tableComment

		plan, err := planFromCurrent(ctx, conn, schema, "items", draft)
		if err != nil {
			t.Fatal(err)
		}
		result, err := applyFromCurrent(ctx, conn, schema, "items", draft, plan.ConfirmHash)
		if err != nil {
			t.Fatal(err)
		}
		if result.Applied != len(plan.Statements) {
			for _, status := range result.Statuses {
				if status.Error != nil {
					t.Logf("statement %d %s: %v (%+v)", status.Index, status.Status,
						status.Error.Params["reason"], plan.Statements[status.Index].Sql)
				}
			}
			t.Fatalf("applied=%d of %d: %+v", result.Applied, len(plan.Statements), result.Statuses)
		}

		create := showCreate()
		for _, want := range []string{"`slug`", "reworded", "`note`", "COMMENT='the items table'"} {
			if !strings.Contains(create, want) {
				t.Fatalf("create table missing %q:\n%s", want, create)
			}
		}
		if strings.Contains(create, "`seq`") {
			t.Fatal("dropped column still present:\n" + create)
		}
		// The renamed column kept its data.
		var slug sql.NullString
		if err := control.QueryRowContext(ctx,
			"SELECT slug FROM `"+schema+"`.`items` WHERE id = 1").Scan(&slug); err != nil || slug.String != "abc" {
			t.Fatalf("renamed column data: %v %q", err, slug.String)
		}
	})

	t.Run("apply_reorders_columns", func(t *testing.T) {
		draft := draftOf()
		// Move the tail column to the front — one rebuild statement,
		// the longest sorted subsequence stays put.
		rows := draft.Columns
		draft.Columns = append([]domain.StructureColumn{rows[len(rows)-1]}, rows[:len(rows)-1]...)
		plan, err := planFromCurrent(ctx, conn, schema, "items", draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 1 || plan.Statements[0].Tier != domain.StructureTierRebuild {
			for _, statement := range plan.Statements {
				t.Logf("%s %s: %s", statement.Column, statement.Tier, statement.Sql)
			}
			t.Fatalf("want one rebuild position move, got %d", len(plan.Statements))
		}
		result, err := applyFromCurrent(ctx, conn, schema, "items", draft, plan.ConfirmHash)
		if err != nil || result.Applied != 1 {
			t.Fatalf("apply: %v %+v", err, result)
		}
		create := showCreate()
		noteAt, idAt := strings.Index(create, "`note`"), strings.Index(create, "`id`")
		if noteAt < 0 || idAt < 0 || noteAt > idAt {
			t.Fatalf("the moved column must lead:\n%s", create)
		}
	})

	t.Run("plan_ignores_a_column_added_after_the_snapshot", func(t *testing.T) {
		// A change another session made after the load must not appear
		// in the plan: the whole-grid drop reaches only snapshot
		// columns, and the snapshot holds what the client loaded.
		snapshot, err := conn.ReadStructureSnapshot(ctx, schema, "items")
		if err != nil {
			t.Fatal(err)
		}
		draft := draftOf() // the client's grid as it loaded
		columnByName(draft, "label").Comment = "local edit"
		exec("ALTER TABLE `" + schema + "`.`items` ADD COLUMN external_note VARCHAR(10) NULL")

		plan, err := conn.PlanStructureChange(ctx, snapshot, draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 1 {
			t.Fatalf("want one merged ALTER, got %d: %+v", len(plan.Statements), plan.Statements)
		}
		if strings.Contains(plan.Statements[0].Sql, "external_note") {
			t.Fatalf("the plan must not touch the external column:\n%s", plan.Statements[0].Sql)
		}
		result, err := conn.ApplyStructureChange(ctx, snapshot, draft, plan.ConfirmHash)
		if err != nil {
			t.Fatal(err)
		}
		if result.Applied != len(plan.Statements) {
			t.Fatalf("applied=%d of %d: %+v", result.Applied, len(plan.Statements), result.Statuses)
		}
		create := showCreate()
		if !strings.Contains(create, "`external_note`") {
			t.Fatal("the externally added column must survive the apply")
		}
		if !strings.Contains(create, "local edit") {
			t.Fatal("the reviewed edit must land")
		}
		// Leave the shared table in the shape the earlier subtests knew.
		exec("ALTER TABLE `" + schema + "`.`items` DROP COLUMN external_note")
	})

	t.Run("apply_reports_a_dropped_table_as_the_servers_error", func(t *testing.T) {
		exec("CREATE TABLE `" + schema + "`.`vanish` (id INT PRIMARY KEY, note VARCHAR(10) NULL)")
		snapshot, err := conn.ReadStructureSnapshot(ctx, schema, "vanish")
		if err != nil {
			t.Fatal(err)
		}
		draft := domain.StructureDraft{
			Columns: []domain.StructureColumn{
				{Origin: "id", Name: "id", Type: "int", Nullable: false, Primary: true},
				{Origin: "note", Name: "note", Type: "varchar(10)", Nullable: true, Comment: "gone table"},
			},
		}
		plan, err := conn.PlanStructureChange(ctx, snapshot, draft)
		if err != nil {
			t.Fatal(err)
		}
		// The plan no longer reads the table, so a table dropped after
		// the load surfaces where the server raises it: the execution's
		// own error, reported per statement.
		exec("DROP TABLE `" + schema + "`.`vanish`")

		result, err := conn.ApplyStructureChange(ctx, snapshot, draft, plan.ConfirmHash)
		if err != nil {
			t.Fatal(err)
		}
		if len(result.Statuses) != 1 || result.Statuses[0].Status != domain.StructureStatusFailed {
			t.Fatalf("the dropped table must fail its statement, got %+v", result.Statuses)
		}
		if failed := result.Statuses[0]; failed.Error == nil || failed.Error.Params["err_code"] == nil {
			t.Fatalf("the failure must carry the server code: %+v", failed)
		}
	})
}

func removeDraftColumn(columns []domain.StructureColumn, origin string) []domain.StructureColumn {
	kept := make([]domain.StructureColumn, 0, len(columns))
	for _, column := range columns {
		if column.Origin != origin {
			kept = append(kept, column)
		}
	}
	return kept
}

// TestStructureGeneratedColumnEdits pins the generated-column path:
// edits carry the expression verbatim (a MODIFY without the AS clause
// silently turns the column plain — the pitfall the carry-over exists
// for), and drops move like any other column's.
func TestStructureGeneratedColumnEdits(t *testing.T) {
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
	if _, err := control.ExecContext(ctx, "CREATE DATABASE `"+schema+"`"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = control.ExecContext(ctx, "DROP DATABASE `"+schema+"`") })
	if _, err := control.ExecContext(ctx, "CREATE TABLE `"+schema+"`.g ("+
		"a INT, doubled INT GENERATED ALWAYS AS (a * 2) STORED)"); err != nil {
		t.Fatal(err)
	}

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	columns, err := conn.Columns(ctx, schema, "g")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.ToUpper(columns[1].Extra), "GENERATED") {
		t.Fatalf("extra must surface the generated marker: %+v", columns[1])
	}
	draft := domain.StructureDraft{Columns: []domain.StructureColumn{
		{Origin: "a", Name: "a", Type: columns[0].Type, Nullable: true},
		{Origin: "doubled", Name: "doubled", Type: columns[1].Type, Nullable: true, Comment: "edited"},
	}}
	plan, err := planFromCurrent(ctx, conn, schema, "g", draft)
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.Statements) != 1 || plan.Statements[0].Column != "doubled" {
		t.Fatalf("want one statement over the generated column: %+v", plan.Statements)
	}
	if !strings.Contains(plan.Statements[0].Sql, "GENERATED ALWAYS AS") ||
		!strings.Contains(plan.Statements[0].Sql, "STORED") {
		t.Fatalf("the edit must carry the expression and storage: %q", plan.Statements[0].Sql)
	}
	result, err := applyFromCurrent(ctx, conn, schema, "g", draft, plan.ConfirmHash)
	if err != nil || result.Applied != 1 {
		t.Fatalf("apply: %v %+v", err, result)
	}
	var create string
	if err := control.QueryRowContext(ctx,
		"SHOW CREATE TABLE `"+schema+"`.`g`").Scan(new(sql.NullString), &create); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(create, "GENERATED ALWAYS AS") || !strings.Contains(create, "COMMENT 'edited'") {
		t.Fatalf("the expression and the edit must both survive:\n%s", create)
	}

	// Dropping the generated column moves like any other.
	drop := domain.StructureDraft{Columns: []domain.StructureColumn{
		{Origin: "a", Name: "a", Type: columns[0].Type, Nullable: true},
	}}
	plan, err = planFromCurrent(ctx, conn, schema, "g", drop)
	if err != nil || len(plan.Statements) != 1 || plan.Statements[0].Kind != domain.StructureKindDrop {
		t.Fatalf("dropping the generated column: %v %+v", err, plan.Statements)
	}
	if _, err := applyFromCurrent(ctx, conn, schema, "g", drop, plan.ConfirmHash); err != nil {
		t.Fatal(err)
	}
	if err := control.QueryRowContext(ctx,
		"SHOW CREATE TABLE `"+schema+"`.`g`").Scan(new(sql.NullString), &create); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(create, "doubled") {
		t.Fatalf("the dropped generated column must be gone:\n%s", create)
	}
}

// TestStructureSridCarry pins the spatial SRID binding: the attribute
// never shows in information_schema, and an unrelated MODIFY must
// carry it — the plan's statement and the surviving table both keep
// it.
func TestStructureSridCarry(t *testing.T) {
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
	if _, err := control.ExecContext(ctx, "CREATE DATABASE `"+schema+"`"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = control.ExecContext(ctx, "DROP DATABASE `"+schema+"`") })
	if _, err := control.ExecContext(ctx, "CREATE TABLE `"+schema+"`.s ("+
		"id INT PRIMARY KEY, spot GEOMETRY SRID 4326 NOT NULL)"); err != nil {
		t.Fatal(err)
	}

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	columns, err := conn.Columns(ctx, schema, "s")
	if err != nil {
		t.Fatal(err)
	}
	draft := domain.StructureDraft{Columns: []domain.StructureColumn{
		{Origin: "id", Name: "id", Type: columns[0].Type, Primary: true},
		{Origin: "spot", Name: "spot", Type: columns[1].Type, Comment: "edited"},
	}}
	plan, err := planFromCurrent(ctx, conn, schema, "s", draft)
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.Statements) != 1 {
		t.Fatalf("want one statement: %+v", plan.Statements)
	}
	if !strings.Contains(plan.Statements[0].Sql, "SRID 4326") {
		t.Fatalf("the MODIFY must carry the SRID binding: %q", plan.Statements[0].Sql)
	}
	result, err := applyFromCurrent(ctx, conn, schema, "s", draft, plan.ConfirmHash)
	if err != nil || result.Applied != 1 {
		t.Fatalf("apply: %v %+v", err, result)
	}
	var create string
	if err := control.QueryRowContext(ctx,
		"SHOW CREATE TABLE `"+schema+"`.`s`").Scan(new(sql.NullString), &create); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(create, "SRID 4326") || !strings.Contains(create, "COMMENT 'edited'") {
		t.Fatalf("the binding and the edit must both survive:\n%s", create)
	}
}

// TestStructureCarryEdgeCases pins the quieter carry-over and grading
// paths against a real server: an unrelated MODIFY carries invisibility,
// backslash literals survive the quoting round trip, and a decimal
// scale narrowing grades as data loss — strict mode rounds the extra
// digits away without an error, so the tier is the only warning.
func TestStructureCarryEdgeCases(t *testing.T) {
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
	if _, err := control.ExecContext(ctx, "CREATE DATABASE `"+schema+"`"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = control.ExecContext(ctx, "DROP DATABASE `"+schema+"`") })
	if _, err := control.ExecContext(ctx, "CREATE TABLE `"+schema+"`.carry ("+
		"id INT PRIMARY KEY, "+
		"amount DECIMAL(10,4) NOT NULL, "+
		"hidden INT NOT NULL DEFAULT 0 INVISIBLE, "+
		"path VARCHAR(100) NULL)"); err != nil {
		t.Fatal(err)
	}
	if _, err := control.ExecContext(ctx,
		"INSERT INTO `"+schema+"`.carry (id, amount, path) VALUES (1, 1.2345, 'x')"); err != nil {
		t.Fatal(err)
	}

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	columns, err := conn.Columns(ctx, schema, "carry")
	if err != nil {
		t.Fatal(err)
	}
	draft := domain.StructureDraft{}
	for _, column := range columns {
		draft.Columns = append(draft.Columns, domain.StructureColumn{
			Origin: column.Name, Name: column.Name, Type: column.Type,
			Nullable: column.Nullable, Default: column.Default, Comment: column.Comment,
		})
	}
	for index := range draft.Columns {
		switch draft.Columns[index].Origin {
		case "amount":
			draft.Columns[index].Type = "decimal(10,2)"
		case "hidden":
			draft.Columns[index].Comment = "stealth"
		case "path":
			draft.Columns[index].Comment = `C:\tools`
		}
	}

	plan, err := planFromCurrent(ctx, conn, schema, "carry", draft)
	if err != nil {
		t.Fatal(err)
	}
	for _, statement := range plan.Statements {
		switch statement.Column {
		case "amount":
			if statement.Tier != domain.StructureTierDataLoss {
				t.Fatalf("decimal scale narrowing must grade data loss: %+v", statement)
			}
		case "hidden":
			if !strings.Contains(statement.Sql, "INVISIBLE") {
				t.Fatalf("an unrelated edit must carry INVISIBLE: %q", statement.Sql)
			}
		case "path":
			if !strings.Contains(statement.Sql, `'C:\\tools'`) {
				t.Fatalf("a backslash comment must double: %q", statement.Sql)
			}
		}
	}
	result, err := applyFromCurrent(ctx, conn, schema, "carry", draft, plan.ConfirmHash)
	if err != nil || result.Applied != len(plan.Statements) {
		for _, status := range result.Statuses {
			if status.Error != nil {
				t.Logf("statement %d %s: %v (%+v)", status.Index, status.Status,
					status.Error.Params["reason"], plan.Statements[status.Index].Sql)
			}
		}
		t.Fatalf("apply: %v applied=%d of %d", err, result.Applied, len(plan.Statements))
	}

	var create string
	if err := control.QueryRowContext(ctx,
		"SHOW CREATE TABLE `"+schema+"`.`carry`").Scan(new(sql.NullString), &create); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(create, "INVISIBLE") {
		t.Fatal("invisibility must survive the edit:\n" + create)
	}
	var comment string
	if err := control.QueryRowContext(ctx,
		"SELECT column_comment FROM information_schema.columns "+
			"WHERE table_schema = ? AND table_name = 'carry' AND column_name = 'path'",
		schema).Scan(&comment); err != nil || comment != `C:\tools` {
		t.Fatalf("backslash comment round trip: %v %q", err, comment)
	}
	// The narrowing the tier warned about: strict mode rounds silently.
	var amount string
	if err := control.QueryRowContext(ctx,
		"SELECT amount FROM `"+schema+"`.`carry` WHERE id = 1").Scan(&amount); err != nil || amount != "1.23" {
		t.Fatalf("scaled amount: %v %q", err, amount)
	}
}

// allTypesCreate is the kitchen-sink table: every column type family
// and definition attribute MySQL 8 accepts in one place. The same
// statement seeds the dev database's hand-test copy.
const allTypesCreate = `CREATE TABLE %s.all_types (
		pk BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
		t_tinyint TINYINT NOT NULL DEFAULT 1,
		t_smallint SMALLINT UNSIGNED NULL,
		t_mediumint MEDIUMINT NOT NULL,
		t_int_zf INT(5) ZEROFILL NULL,
		t_bigint BIGINT NOT NULL,
		t_decimal DECIMAL(10,4) NOT NULL DEFAULT 0.5000,
		t_numeric NUMERIC(8,2) NULL,
		t_float FLOAT NULL,
		t_double DOUBLE NOT NULL DEFAULT 2.5,
		t_bit BIT(8) NULL,
		t_char CHAR(10) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NULL,
		t_varchar VARCHAR(255) NOT NULL DEFAULT 'seed',
		t_tinytext TINYTEXT NULL,
		t_text TEXT NULL,
		t_mediumtext MEDIUMTEXT NULL,
		t_longtext LONGTEXT NULL,
		t_enum ENUM('alpha','beta','gamma') NOT NULL DEFAULT 'alpha',
		t_set SET('x','y','z') NULL,
		t_binary BINARY(16) NULL,
		t_varbinary VARBINARY(64) NULL,
		t_blob BLOB NULL,
		t_date DATE NULL,
		t_time TIME(3) NULL,
		t_datetime DATETIME(3) NULL,
		t_ts TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
		t_year YEAR NULL,
		t_json JSON NULL,
		t_geom GEOMETRY NULL,
		t_expr INT AS (1 + 1) STORED,
		t_virt INT AS (t_mediumint + 1) VIRTUAL,
		t_invisible INT NOT NULL DEFAULT 7 INVISIBLE,
		KEY k_mid (t_mediumint)
	)`

// TestStructureAllTypes drives the plan channel over the kitchen-sink
// table. The echo plan must come back empty — any comparison or
// carry-over defect surfaces as a phantom statement against some type
// family — and an unrelated comment edit must carry each attribute
// family whole into its MODIFY and survive the apply.
func concat(carry map[string][]string) []string {
	all := make([]string, 0, len(carry)*2)
	for _, wants := range carry {
		all = append(all, wants...)
	}
	return all
}

func TestStructureAllTypes(t *testing.T) {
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
	if _, err := control.ExecContext(ctx, "CREATE DATABASE `"+schema+"`"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = control.ExecContext(ctx, "DROP DATABASE `"+schema+"`") })
	if _, err := control.ExecContext(ctx,
		fmt.Sprintf(allTypesCreate, "`"+schema+"`")); err != nil {
		t.Fatal(err)
	}
	if _, err := control.ExecContext(ctx,
		"INSERT INTO `"+schema+"`.all_types (t_tinyint, t_mediumint, t_bigint, t_decimal, t_double, t_varchar, t_enum) "+
			"VALUES (1, 5, 9, 1.2345, 0.5, 'row', 'beta')"); err != nil {
		t.Fatal(err)
	}

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	echo := func() domain.StructureDraft {
		t.Helper()
		columns, err := conn.Columns(ctx, schema, "all_types")
		if err != nil {
			t.Fatal(err)
		}
		// The key's members: the PK member names through the same
		// information_schema view the plan channel reads.
		var pkColumns struct{ names []string }
		keyRows, err := conn.db.QueryContext(ctx, `
			SELECT column_name FROM information_schema.statistics
			WHERE table_schema = ? AND table_name = ? AND index_name = 'PRIMARY'
			ORDER BY seq_in_index`, schema, "all_types")
		if err != nil {
			t.Fatal(err)
		}
		for keyRows.Next() {
			var name string
			if err := keyRows.Scan(&name); err != nil {
				t.Fatal(err)
			}
			pkColumns.names = append(pkColumns.names, name)
		}
		keyRows.Close()
		keyMember := make(map[string]bool)
		for _, name := range pkColumns.names {
			keyMember[name] = true
		}
		draft := domain.StructureDraft{}
		for _, column := range columns {
			// The rare attributes echo in the wire's untouched states:
			// empty stage words and empty charset spell "carry the current
			// one" — an untouched echo must plan zero statements.
			autoIncrement := ""
			if strings.Contains(column.Extra, "auto_increment") {
				autoIncrement = "on"
			}
			invisible := ""
			if strings.Contains(column.Extra, "INVISIBLE") {
				invisible = "on"
			}
			onUpdate := ""
			if marker := strings.Index(column.Extra, "on update "); marker >= 0 {
				onUpdate = strings.TrimSpace(column.Extra[marker+len("on update "):])
			}
			draft.Columns = append(draft.Columns, domain.StructureColumn{
				Origin: column.Name, Name: column.Name, Type: column.Type,
				Nullable: column.Nullable, Default: column.Default, Comment: column.Comment,
				Primary:       keyMember[column.Name],
				AutoIncrement: autoIncrement, OnUpdate: onUpdate,
				Charset: column.Charset, Collation: column.Collation,
				Invisible: invisible,
			})
		}
		return draft
	}

	t.Run("echo_plans_nothing_across_all_types", func(t *testing.T) {
		plan, err := planFromCurrent(ctx, conn, schema, "all_types", echo())
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 0 {
			for _, statement := range plan.Statements {
				t.Logf("phantom statement over %q: %s", statement.Column, statement.Sql)
			}
			t.Fatalf("an untouched echo must plan zero statements, got %d", len(plan.Statements))
		}
	})

	t.Run("unrelated_edits_carry_every_attribute_family", func(t *testing.T) {
		draft := echo()
		carry := map[string][]string{
			// The rendered text keeps each family's current spelling whole.
			"pk":          {"bigint unsigned", "AUTO_INCREMENT"},
			"t_int_zf":    {"zerofill"},
			"t_ts":        {"DEFAULT CURRENT_TIMESTAMP(3)", "on update CURRENT_TIMESTAMP(3)"},
			"t_char":      {"CHARACTER SET utf8mb4", "COLLATE utf8mb4_general_ci"},
			"t_decimal":   {"decimal(10,4)", "DEFAULT 0.5000"},
			"t_invisible": {"INVISIBLE"},
		}
		for index := range draft.Columns {
			if _, wanted := carry[draft.Columns[index].Origin]; wanted {
				draft.Columns[index].Comment = "touched"
			}
		}
		plan, err := planFromCurrent(ctx, conn, schema, "all_types", draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Statements) != 1 {
			for _, statement := range plan.Statements {
				t.Logf("statement over %q: %s", statement.Column, statement.Sql)
			}
			t.Fatalf("want one merged ALTER (the channel renders one statement per run), got %d",
				len(plan.Statements))
		}
		for _, want := range concat(carry) {
			if !strings.Contains(strings.ToLower(plan.Statements[0].Sql), strings.ToLower(want)) {
				t.Fatalf("the merged ALTER must carry %q:\n%s", want, plan.Statements[0].Sql)
			}
		}

		result, err := applyFromCurrent(ctx, conn, schema, "all_types", draft, plan.ConfirmHash)
		if err != nil || result.Applied != len(plan.Statements) {
			for _, status := range result.Statuses {
				if status.Error != nil {
					t.Logf("statement %d %s: %v", status.Index, status.Status, status.Error.Params["reason"])
				}
			}
			t.Fatalf("apply: %v applied=%d of %d", err, result.Applied, len(plan.Statements))
		}
		var create string
		if err := control.QueryRowContext(ctx,
			"SHOW CREATE TABLE `"+schema+"`.`all_types`").Scan(new(sql.NullString), &create); err != nil {
			t.Fatal(err)
		}
		for _, want := range []string{
			"AUTO_INCREMENT", "zerofill", "ON UPDATE CURRENT_TIMESTAMP(3)",
			"COLLATE utf8mb4_general_ci", "DEFAULT '0.5000'", "INVISIBLE",
			"GENERATED ALWAYS AS", "VIRTUAL",
		} {
			if !strings.Contains(create, want) {
				t.Fatalf("create table lost %q:\n%s", want, create)
			}
		}
		// The touched row's data survived the carrying edits whole.
		var decimalValue string
		if err := control.QueryRowContext(ctx,
			"SELECT t_decimal FROM `"+schema+"`.all_types WHERE pk = 1").Scan(&decimalValue); err != nil || decimalValue != "1.2345" {
			t.Fatalf("decimal data: %v %q", err, decimalValue)
		}
	})
}
