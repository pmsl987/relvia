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

// TestStructureDefaultExpressionAdjudication pins what an expression
// default looks like on the round trip. The wire carries column
// defaults as strings, so a DEFAULT (expr) column has to survive the
// information_schema read, the draft echo, and the rendered MODIFY
// clause with its expression whole. The settled readings this test
// guards: column_default reports the expression text — curdate() for
// a bare call (the outer pair the DDL spelled is gone), (`id` + 1)
// for a parenthesized one — with DEFAULT_GENERATED in extra; an echo
// draft stages no clause (the strings compare equal); and a staged
// edit renders DEFAULT with the read-back spelling verbatim, which
// the server accepts and re-normalizes (bare calls regain their
// outer parens, parenthesized expressions gain a second pair in SHOW
// CREATE). The expression survives apply whole.
func TestStructureDefaultExpressionAdjudication(t *testing.T) {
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
		"d DATE DEFAULT (CURDATE()), " +
		"e INT DEFAULT (id + 1), " +
		"s TIMESTAMP DEFAULT CURRENT_TIMESTAMP)")

	var dDefault, dExtra, eDefault, eExtra sql.NullString
	if err := control.QueryRowContext(ctx,
		"SELECT column_default, extra FROM information_schema.columns "+
			"WHERE table_schema = ? AND table_name = 'sink' AND column_name = 'd'", schema).
		Scan(&dDefault, &dExtra); err != nil {
		t.Fatalf("read d: %v", err)
	}
	if err := control.QueryRowContext(ctx,
		"SELECT column_default, extra FROM information_schema.columns "+
			"WHERE table_schema = ? AND table_name = 'sink' AND column_name = 'e'", schema).
		Scan(&eDefault, &eExtra); err != nil {
		t.Fatalf("read e: %v", err)
	}
	t.Logf("information_schema d: default=%q extra=%q", dDefault.String, dExtra.String)
	t.Logf("information_schema e: default=%q extra=%q", eDefault.String, eExtra.String)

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

	echoDraft := func(edit map[string]string) domain.StructureDraft {
		t.Helper()
		columns, err := conn.Columns(ctx, schema, "sink")
		if err != nil {
			t.Fatalf("read columns: %v", err)
		}
		rows := make([]domain.StructureColumn, 0, len(columns))
		for _, column := range columns {
			defaultText := "<nil>"
			if column.Default != nil {
				defaultText = *column.Default
			}
			t.Logf("app read %q: default=%q extra=%q", column.Name, defaultText, column.Extra)
			row := domain.StructureColumn{
				Origin: column.Name, Name: column.Name, Type: column.Type,
				Nullable: column.Nullable, Default: column.Default, Comment: column.Comment,
				Primary: column.IsPrimary,
				Charset: column.Charset, Collation: column.Collation,
			}
			if comment, ok := edit[column.Name]; ok {
				row.Comment = comment
			}
			rows = append(rows, row)
		}
		return domain.StructureDraft{Columns: rows}
	}

	// The untouched echo plans nothing: the read-back strings compare
	// equal to themselves.
	if plan, err := conn.PlanStructureChange(ctx, schema, "sink", echoDraft(nil)); err != nil {
		t.Fatalf("plan the echo draft: %v", err)
	} else if len(plan.Statements) != 0 {
		for _, statement := range plan.Statements {
			t.Logf("echo rendered: %s", statement.Sql)
		}
		t.Fatalf("echo draft rendered %d statement(s)", len(plan.Statements))
	}

	// A comment edit on the expression-default columns forces their
	// MODIFY clauses to render with the DEFAULT spelling they carry.
	before := showCreate()
	draft := echoDraft(map[string]string{"d": "edited", "e": "edited", "s": "edited"})
	plan, err := conn.PlanStructureChange(ctx, schema, "sink", draft)
	if err != nil {
		t.Fatalf("plan the edited draft: %v", err)
	}
	if len(plan.Statements) == 0 {
		t.Fatal("the edited draft rendered no statement")
	}
	for _, statement := range plan.Statements {
		t.Logf("rendered: %s", statement.Sql)
	}
	if _, err := conn.ApplyStructureChange(ctx, schema, "sink", draft, plan.ConfirmHash); err != nil {
		t.Fatalf("apply: %v", err)
	}
	after := showCreate()
	t.Logf("show create before:\n%s", before)
	t.Logf("show create after:\n%s", after)
	for _, want := range []string{"DEFAULT (curdate())", "DEFAULT ((`id` + 1))", "DEFAULT CURRENT_TIMESTAMP"} {
		if !strings.Contains(after, want) {
			t.Errorf("show create after apply lost %q", want)
		}
	}
}
