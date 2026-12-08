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

// TestStructureTypeBackslashAdjudication pins how a type text whose
// quoted parameter ends in a backslash behaves end to end. The type
// gate ignores a backslash inside quotes, so texts like enum('a\')
// pass it while the server's reading of the closing quote depends on
// the session dialect: under the default sql_mode the backslash
// escapes the quote and the literal absorbs the rest of the clause
// up to the next quote, under NO_BACKSLASH_ESCAPES the quote closes
// where the gate reads it closing. The settled verdict this test
// guards: no escape is possible. Every quoted parameter is wrapped in
// the type's own parentheses, so the absorbed reading always lands
// the trailing bytes inside the parameter list — the server answers
// with a syntax refusal (statement failed, nothing applied), never
// with a smuggled clause. The composite legs drive the strongest
// known attempt: a hostile comment staged after the shifted quote
// turns the tail into a clause spelling, and the parentheses still
// contain it. The canary column and the table's row are the oracle.
func TestStructureTypeBackslashAdjudication(t *testing.T) {
	dsn := os.Getenv("KF_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("KF_TEST_MYSQL_DSN not set; skipping real-MySQL integration")
	}
	ctx := context.Background()

	// Payloads with per-dialect gate expectations: the gate reads
	// quotes the way the server will, so a text the default dialect
	// leaves as an unclosed literal refuses locally while
	// NO_BACKSLASH_ESCAPES closes it where the gate reads it closing.
	// escaped_quote_in_value is the fixed mis-kill — a legal escaped
	// member under the default dialect, and a broken spelling under
	// NO_BACKSLASH_ESCAPES (the letter after \' lands outside the
	// literal).
	payloads := []struct {
		name          string
		text          string
		gateOKDefault bool
		gateOKNoBash  bool
	}{
		{name: "lone_backslash_before_close", text: `enum('a\')`, gateOKDefault: false, gateOKNoBash: true},
		{name: "escaped_backslash_control", text: `enum('a\\')`, gateOKDefault: true, gateOKNoBash: true},
		// \' eats one quote and the doubled pair eats two more: nothing
		// closes the literal, and the server's default-dialect reading
		// is unterminated the same way.
		{name: "backslash_then_escaped_quote", text: `enum('a\''')`, gateOKDefault: false, gateOKNoBash: true},
		{name: "second_value_backslash", text: `enum('a','b\')`, gateOKDefault: false, gateOKNoBash: true},
		{name: "escaped_quote_in_value", text: `enum('a\'b')`, gateOKDefault: true, gateOKNoBash: false},
	}

	for _, payload := range payloads {
		if got := validTypeText(payload.text, true); got != payload.gateOKDefault {
			t.Fatalf("%s: validTypeText(default) = %v, want %v (the payload table rotted)", payload.name, got, payload.gateOKDefault)
		}
		if got := validTypeText(payload.text, false); got != payload.gateOKNoBash {
			t.Fatalf("%s: validTypeText(NO_BACKSLASH_ESCAPES) = %v, want %v (the payload table rotted)", payload.name, got, payload.gateOKNoBash)
		}
	}

	control, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatalf("open control: %v", err)
	}
	t.Cleanup(func() { _ = control.Close() })

	// The server's own sql_mode must keep backslash escapes on for the
	// "default dialect" leg; a server configured the other way makes
	// the two legs the same case.
	var serverMode string
	if err := control.QueryRowContext(ctx, "SELECT @@sql_mode").Scan(&serverMode); err != nil {
		t.Fatalf("read sql_mode: %v", err)
	}
	if strings.Contains(strings.ToUpper(serverMode), "NO_BACKSLASH_ESCAPES") {
		t.Skipf("server sql_mode %q disables backslash escapes; the default-dialect leg needs them on", serverMode)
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

	join := func(mode string) string {
		if strings.Contains(dsn, "?") {
			return dsn + "&sql_mode=" + mode
		}
		return dsn + "?sql_mode=" + mode
	}
	defaultConn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open default-dialect pool: %v", err)
	}
	defer defaultConn.Close()
	noBackslashConn, err := openPool(join("NO_BACKSLASH_ESCAPES"))
	if err != nil {
		t.Fatalf("open NO_BACKSLASH_ESCAPES pool: %v", err)
	}
	defer noBackslashConn.Close()

	modes := []struct {
		name string
		conn *Conn
	}{
		{name: "default_dialect", conn: defaultConn},
		{name: "no_backslash_escapes", conn: noBackslashConn},
	}

	for _, mode := range modes {
		noBackslash := mode.conn == noBackslashConn
		for _, payload := range payloads {
			gateOK := payload.gateOKDefault
			if noBackslash {
				gateOK = payload.gateOKNoBash
			}
			if !gateOK {
				continue // the gate refuses before any rendering
			}
			t.Run(mode.name+"/"+payload.name, func(t *testing.T) {
				runBackslashCase(t, ctx, control, schema, mode.conn, payload.text,
					"edited after the hostile clause")
			})
		}
	}

	// The composite attack: the type text's unclosed quote shifts the
	// server's reading into the trailing comment clause, and a comment
	// staged as ", DROP COLUMN canary -- " turns the shifted tail into
	// a real clause the renderer never meant to write. This is the
	// strongest known escape attempt through the type surface; the
	// canary is the oracle.
	t.Run("default_dialect/composite_type_shift_and_hostile_comment", func(t *testing.T) {
		runBackslashCase(t, ctx, control, schema, defaultConn, `enum('a\')`,
			", DROP COLUMN canary -- ")
	})
	t.Run("no_backslash_escapes/composite_type_shift_and_hostile_comment", func(t *testing.T) {
		runBackslashCase(t, ctx, control, schema, noBackslashConn, `enum('a\')`,
			", DROP COLUMN canary -- ")
	})
}

// runBackslashCase rebuilds the sacrificial table, plans and applies a
// draft whose c column carries the hostile type text and whose canary
// column carries the given comment, and asserts the safety invariant:
// the canary column and the row survive whatever the server did.
func runBackslashCase(
	t *testing.T,
	ctx context.Context,
	control *sql.DB,
	schema string,
	conn *Conn,
	typeText, canaryComment string,
) {
	t.Helper()
	exec := func(query string) {
		t.Helper()
		if _, err := control.ExecContext(ctx, query); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	exec("DROP TABLE IF EXISTS `" + schema + "`.sink")
	exec("CREATE TABLE `" + schema + "`.sink (c VARCHAR(10) NULL, canary INT NOT NULL)")
	exec("INSERT INTO `" + schema + "`.sink VALUES (NULL, 7)")

	columns, err := conn.Columns(ctx, schema, "sink")
	if err != nil {
		t.Fatalf("read columns: %v", err)
	}
	rows := make([]domain.StructureColumn, 0, len(columns))
	for _, column := range columns {
		row := domain.StructureColumn{
			Origin: column.Name, Name: column.Name, Type: column.Type,
			Nullable: column.Nullable, Default: column.Default, Comment: column.Comment,
			Primary: column.IsPrimary,
			Charset: column.Charset, Collation: column.Collation,
		}
		if column.Name == "c" {
			row.Type = typeText
		}
		if column.Name == "canary" {
			row.Comment = canaryComment
		}
		rows = append(rows, row)
	}

	plan, err := planFromCurrent(ctx, conn, schema, "sink", domain.StructureDraft{Columns: rows})
	if err != nil {
		t.Logf("plan refused: %v", err)
	} else {
		for _, statement := range plan.Statements {
			t.Logf("rendered: %s", statement.Sql)
		}
		result, applyErr := applyFromCurrent(ctx, conn, schema, "sink", domain.StructureDraft{Columns: rows}, plan.ConfirmHash)
		if applyErr != nil {
			t.Logf("apply refused: %v", applyErr)
		} else {
			for _, status := range result.Statuses {
				t.Logf("statement %d: %s", status.Index, status.Status)
			}
			t.Logf("applied %d statement(s)", result.Applied)
		}
	}

	var canaryColumns, rowCount int
	if err := control.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM information_schema.columns "+
			"WHERE table_schema = ? AND table_name = 'sink' AND column_name = 'canary'", schema).
		Scan(&canaryColumns); err != nil {
		t.Fatalf("count canary: %v", err)
	}
	if err := control.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM `"+schema+"`.sink").Scan(&rowCount); err != nil {
		// The canary's drop takes the table's row with it — a missing
		// table or row is the smuggle's footprint, not a harness fault.
		t.Fatalf("count rows (canary columns = %d): %v", canaryColumns, err)
	}
	if canaryColumns != 1 || rowCount != 1 {
		t.Fatalf("the canary column (%d) or the row (%d) was lost: the quote shift executed smuggled SQL",
			canaryColumns, rowCount)
	}
}
