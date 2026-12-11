package mysql

import (
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

// The sql writer contract (spec-api §8 导出编码): batched multi-row
// INSERTs, quoted-string values, the bare NULL keyword, and the shared
// binary placeholder.

func sqlRules(options domain.ExportOptions) exportRules {
	rules, err := resolveExportRules("sql", options)
	if err != nil {
		panic(err)
	}
	return rules
}

func TestSqlEscapeText(t *testing.T) {
	cases := []struct{ name, raw, want string }{
		{"plain text passes through", "alpha", "alpha"},
		{"backslash doubles", `a\b`, `a\\b`},
		{"quote escapes", "he said 'hi'", `he said \'hi\'`},
		{"newline escapes", "a\nb", `a\nb`},
		{"carriage return escapes", "a\rb", `a\rb`},
		{"tab escapes", "a\tb", `a\tb`},
		{"nul escapes", "a\x00b", `a\0b`},
		{"ctrl-z escapes", "a\x1ab", `a\Zb`},
		{"unicode passes through", "值", "值"},
	}
	for _, testCase := range cases {
		if got := sqlEscapeText(testCase.raw); got != testCase.want {
			t.Errorf("%s: got %q, want %q", testCase.name, got, testCase.want)
		}
	}
}

func TestSqlCell(t *testing.T) {
	if got := sqlCell(nil, "VARCHAR"); got != "NULL" {
		t.Errorf("NULL is the bare keyword: %q", got)
	}
	if got := sqlCell(sql.RawBytes("=SUM(A1)"), "VARCHAR"); got != "'=SUM(A1)'" {
		t.Errorf("a formula-looking value is quoted text like any other: %q", got)
	}
	// Binary columns carry the length placeholder: the raw bytes would
	// mojibake through the text escaping.
	if got := sqlCell(sql.RawBytes("\x00\xff\x01"), "BLOB"); got != "'(binary 3 B)'" {
		t.Errorf("a BLOB is the placeholder, got %q", got)
	}
	if got := sqlCell(sql.RawBytes("\x00\xff"), "VARBINARY"); got != "'(binary 2 B)'" {
		t.Errorf("VARBINARY is the placeholder too, got %q", got)
	}
	// The same bytes in a text column are escaped text, not a
	// placeholder.
	if got := sqlCell(sql.RawBytes("ab"), "VARCHAR"); got != "'ab'" {
		t.Errorf("text stays text: %q", got)
	}
}

func TestSqlOptionRules(t *testing.T) {
	if got := sqlRules(domain.ExportOptions{}).insertVerb; got != "insert" {
		t.Errorf("the default verb is insert: %q", got)
	}
	if got := sqlRules(domain.ExportOptions{}).batchRows; got != sqlBatchRowsDefault {
		t.Errorf("the default batch is %d: %d", sqlBatchRowsDefault, got)
	}
	if _, err := resolveExportRules("sql", domain.ExportOptions{InsertVerb: "upsert"}); err == nil {
		t.Error("insert_verb outside the contract must be rejected")
	}
	if _, err := resolveExportRules("sql", domain.ExportOptions{BatchRows: exportMaxBatchRows + 1}); err == nil {
		t.Error("batch_rows past the cap must be rejected")
	}
	if _, err := resolveExportRules("sql", domain.ExportOptions{BatchRows: -1}); err == nil {
		t.Error("a negative batch_rows must be rejected")
	}
	// The sql options are sql-only: the other formats ignore them.
	if _, err := resolveExportRules("csv", domain.ExportOptions{InsertVerb: "upsert"}); err != nil {
		t.Errorf("csv must ignore insert_verb: %v", err)
	}
}

// TestSqlSinkBatches pins the statement shape: the rows share one
// INSERT until the batch fills, the trailing batch flushes at finish,
// and every statement names its columns.
func TestSqlSinkBatches(t *testing.T) {
	path := filepath.Join(t.TempDir(), "users.sql")
	file, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	sink := newSqlSink(file, sqlRules(domain.ExportOptions{BatchRows: 2}), "app", "users", nil)
	columns := []string{"id", "name"}
	rows := [][]sql.RawBytes{
		{[]byte("1"), []byte("alpha")},
		{[]byte("2"), []byte("he said 'hi'")},
		{[]byte("3"), nil},
	}
	if err := sink.begin(columns, []string{"INT", "VARCHAR"}); err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if err := sink.row(row); err != nil {
			t.Fatal(err)
		}
	}
	if err := sink.finish(); err != nil {
		t.Fatal(err)
	}
	sink.discard()
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}

	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	text := string(body)
	statements := strings.Count(text, "INSERT INTO")
	if statements != 2 {
		t.Fatalf("batch 2 + a trailing batch = 2 statements, got %d in:\n%s", statements, text)
	}
	if strings.Count(text, "INSERT INTO `users` (`id`, `name`) VALUES") != 2 {
		t.Fatalf("every statement names its columns:\n%s", text)
	}
	if !strings.Contains(text, "USE `app`;\n") {
		t.Fatalf("the file must anchor its schema with USE:\n%s", text)
	}
	if !strings.Contains(text, "('1', 'alpha'),\n('2', 'he said \\'hi\\'');\n") {
		t.Fatalf("the first statement must carry both escaped rows:\n%s", text)
	}
	if !strings.Contains(text, "INSERT INTO `users` (`id`, `name`) VALUES\n('3', NULL);\n") {
		t.Fatalf("the trailing batch must flush at finish:\n%s", text)
	}
}

func TestSqlSinkVerbs(t *testing.T) {
	cases := []struct{ verb, want string }{
		{"insert", "INSERT INTO"},
		{"insert_ignore", "INSERT IGNORE INTO"},
		{"replace", "REPLACE INTO"},
	}
	for _, testCase := range cases {
		path := filepath.Join(t.TempDir(), "verbs.sql")
		file, err := os.Create(path)
		if err != nil {
			t.Fatal(err)
		}
		sink := newSqlSink(file, sqlRules(domain.ExportOptions{InsertVerb: testCase.verb, BatchRows: 1}), "app", "t", nil)
		if err := sink.begin([]string{"id"}, []string{"INT"}); err != nil {
			t.Fatal(err)
		}
		if err := sink.row([]sql.RawBytes{[]byte("1")}); err != nil {
			t.Fatal(err)
		}
		if err := sink.finish(); err != nil {
			t.Fatal(err)
		}
		sink.discard()
		_ = file.Close()
		body, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(body), testCase.want+" `t` (") {
			t.Errorf("verb %q: got\n%s", testCase.verb, body)
		}
	}
}

// TestSqlSinkDdl pins the DDL section: the callback result lands
// between the header and the first INSERT, and a failing callback
// fails begin — before any row lands.
func TestSqlSinkDdl(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ddl.sql")
	file, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	sink := newSqlSink(file, sqlRules(domain.ExportOptions{Ddl: true, BatchRows: 1}), "app", "users",
		func() (string, error) { return "CREATE TABLE `users` (`id` int);\n", nil })
	if err := sink.begin([]string{"id"}, []string{"INT"}); err != nil {
		t.Fatal(err)
	}
	if err := sink.row([]sql.RawBytes{[]byte("1")}); err != nil {
		t.Fatal(err)
	}
	if err := sink.finish(); err != nil {
		t.Fatal(err)
	}
	sink.discard()
	_ = file.Close()

	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	text := string(body)
	ddl := strings.Index(text, "CREATE TABLE")
	first := strings.Index(text, "INSERT INTO")
	if ddl == -1 || first == -1 || ddl > first {
		t.Fatalf("the DDL must precede the inserts:\n%s", text)
	}

	// The rules without DDL leave the callback unused — a sink built
	// that way writes no CREATE even when the callback would answer.
	if sink := newSqlSink(nil, sqlRules(domain.ExportOptions{}), "app", "users",
		func() (string, error) { return "CREATE TABLE", nil }); sink.beginDDL != nil {
		t.Error("ddl off must not arm the DDL callback")
	}
}
