package mysql

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	_ "github.com/go-sql-driver/mysql"

	"github.com/ykan821/kingfisher/internal/domain"
)

// TestExportIntegration verifies the export writer against a real
// MySQL: multi-page keyset streaming, the shared encoding rules, the
// offset fallback when the order column carries NULLs, and partial-file
// cleanup on a cancelled run. Set KF_TEST_MYSQL_DSN to run.
func TestExportIntegration(t *testing.T) {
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
	schema := fmt.Sprintf("kingfisher_exp_%d", time.Now().UnixNano())
	exec := func(query string) {
		t.Helper()
		if _, err := control.ExecContext(ctx, query); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	exec("CREATE DATABASE `" + schema + "`")
	t.Cleanup(func() { exec("DROP DATABASE `" + schema + "`") })
	exec("CREATE TABLE `" + schema + "`.t (id INT PRIMARY KEY, name VARCHAR(100) NULL)")
	exec("CREATE TABLE `" + schema + "`.n (id INT PRIMARY KEY, k INT NULL)")

	// 2500 rows = three keyset pages; the early rows carry the hostile
	// values the encoding rules exist for — a formula, an empty string,
	// a line break, and a NULL the encoders must keep apart from the
	// empty string.
	values := make([]string, 0, 2500)
	for id := 1; id <= 2500; id++ {
		if id == 4 {
			// The NULL fixture rides the bare keyword — the quoting
			// path below would make it the string 'NULL'.
			values = append(values, "(4, NULL)")
			continue
		}
		name := fmt.Sprintf("row-%d", id)
		switch id {
		case 1:
			name = "=SUM(A1),\"x\""
		case 2:
			name = ""
		case 3:
			name = "line1\nline2"
		}
		if id <= 10 {
			name = fmt.Sprintf("'%s'", strings.ReplaceAll(name, "'", "''"))
			values = append(values, fmt.Sprintf("(%d, %s)", id, name))
		} else {
			values = append(values, fmt.Sprintf("(%d, '%s')", id, name))
		}
	}
	for start := 0; start < len(values); start += 500 {
		exec(fmt.Sprintf("INSERT INTO `%s`.t VALUES %s", schema, strings.Join(values[start:start+500], ",")))
	}
	// n: the first 1500 rows carry a NULL sort key, so page 1 ends on a
	// NULL key row — keyset paging must fall back to offset windows and
	// still deliver every row.
	nullValues := make([]string, 0, 2500)
	for id := 1; id <= 2500; id++ {
		if id <= 1500 {
			nullValues = append(nullValues, fmt.Sprintf("(%d, NULL)", id))
		} else {
			nullValues = append(nullValues, fmt.Sprintf("(%d, %d)", id, id))
		}
	}
	for start := 0; start < len(nullValues); start += 500 {
		exec(fmt.Sprintf("INSERT INTO `%s`.n VALUES %s", schema,
			strings.Join(nullValues[start:start+500], ",")))
	}

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	dir := t.TempDir()
	ordered := domain.QuerySpec{
		Schema: schema, Table: "t",
		Order: []domain.OrderTerm{{Column: "id", Dir: domain.SortAsc}},
	}

	csvPath := filepath.Join(dir, "t.csv")
	csvResult, err := conn.Export(ctx, ordered, "csv", csvPath, domain.ExportOptions{})
	if err != nil {
		t.Fatalf("csv export: %v", err)
	}
	if csvResult.RowsWritten != 2500 {
		t.Fatalf("want 2500 rows, got %d", csvResult.RowsWritten)
	}
	csvBody, err := os.ReadFile(csvPath)
	if err != nil {
		t.Fatal(err)
	}
	csvText := string(csvBody)
	if !strings.HasPrefix(csvText, "\ufeffid,name\r\n") {
		t.Fatalf("csv must start with BOM and header line, got %q", firstN(csvText, 30))
	}
	if !strings.Contains(csvText, "1,\"'=SUM(A1),\"\"x\"\"\"\r\n") {
		t.Fatalf("formula and comma escaping missing: %q", firstN(csvText, 60))
	}
	if !strings.Contains(csvText, "2,\r\n") {
		t.Fatalf("empty string must be an empty field")
	}
	if !strings.Contains(csvText, "4,\\N\r\n") {
		t.Fatalf("null must render as the default \\N literal, distinct from empty")
	}
	if !strings.Contains(csvText, "3,\"line1\nline2\"\r\n") {
		t.Fatalf("line break must be quoted: %q", firstN(csvText, 80))
	}
	if got := strings.Count(csvText, "\r\n"); got != 2501 {
		t.Fatalf("want 2501 CRLF lines (header + rows), got %d", got)
	}

	jsonPath := filepath.Join(dir, "t.json")
	jsonResult, err := conn.Export(ctx, ordered, "json", jsonPath, domain.ExportOptions{})
	if err != nil {
		t.Fatalf("json export: %v", err)
	}
	if jsonResult.RowsWritten != 2500 {
		t.Fatalf("want 2500 rows, got %d", jsonResult.RowsWritten)
	}
	jsonBody, err := os.ReadFile(jsonPath)
	if err != nil {
		t.Fatal(err)
	}
	jsonText := string(jsonBody)
	if !strings.HasPrefix(jsonText, "[\n  {\"id\":1,") {
		t.Fatalf("json must be a record array in column order, got %q", firstN(jsonText, 40))
	}
	if !strings.Contains(jsonText, "\"name\":null") || !strings.Contains(jsonText, "\"name\":\"\"") {
		t.Fatalf("json must keep null and empty string distinct")
	}
	if got := strings.Count(jsonText, "\n  {\"id\":"); got != 2500 {
		t.Fatalf("want 2500 json records, got %d", got)
	}
	if !strings.HasSuffix(jsonText, "}\n]\n") {
		t.Fatalf("json must end with the array close, got %q", lastN(jsonText, 20))
	}

	// Order column with NULLs at a page boundary: keyset paging must
	// fall back to offset windows and still deliver every row.
	nullableOrder := domain.QuerySpec{
		Schema: schema, Table: "n",
		Order: []domain.OrderTerm{{Column: "k", Dir: domain.SortAsc}, {Column: "id", Dir: domain.SortAsc}},
	}
	nullableResult, err := conn.Export(ctx, nullableOrder, "csv", filepath.Join(dir, "n.csv"), domain.ExportOptions{})
	if err != nil {
		t.Fatalf("nullable-order export: %v", err)
	}
	if nullableResult.RowsWritten != 2500 {
		t.Fatalf("nullable-order export lost rows: %d", nullableResult.RowsWritten)
	}

	// An empty match set yields a header-only CSV and an empty json array.
	none := ordered
	none.Where = "1 = 0"
	emptyCsv, err := conn.Export(ctx, none, "csv", filepath.Join(dir, "empty.csv"), domain.ExportOptions{})
	if err != nil || emptyCsv.RowsWritten != 0 {
		t.Fatalf("empty csv export: %+v %v", emptyCsv, err)
	}
	emptyCsvBody, _ := os.ReadFile(filepath.Join(dir, "empty.csv"))
	if string(emptyCsvBody) != "\ufeffid,name\r\n" {
		t.Fatalf("empty csv must be the header line only, got %q", string(emptyCsvBody))
	}
	emptyJson, err := conn.Export(ctx, none, "json", filepath.Join(dir, "empty.json"), domain.ExportOptions{})
	if err != nil || emptyJson.RowsWritten != 0 {
		t.Fatalf("empty json export: %+v %v", emptyJson, err)
	}
	emptyJsonBody, _ := os.ReadFile(filepath.Join(dir, "empty.json"))
	if string(emptyJsonBody) != "[]\n" {
		t.Fatalf("empty json must be an empty array, got %q", string(emptyJsonBody))
	}

	// Wizard options thread through the whole writer: semicolon
	// delimiter, no header, word NULL.
	semicolons, err := conn.Export(ctx, ordered, "csv", filepath.Join(dir, "semi.csv"), domain.ExportOptions{
		Delimiter: ";", NullLiteral: "NULL", Header: func() *bool { value := false; return &value }(),
	})
	if err != nil || semicolons.RowsWritten != 2500 {
		t.Fatalf("semicolon export: %+v %v", semicolons, err)
	}
	semiBody, _ := os.ReadFile(filepath.Join(dir, "semi.csv"))
	semiText := string(semiBody)
	if strings.Contains(semiText, "id;name") {
		t.Fatalf("header must be omitted: %q", firstN(semiText, 30))
	}
	if !strings.Contains(semiText, "1;\"'=SUM(A1),\"\"x\"\"\"\r\n") {
		t.Fatalf("semicolon fields: %q", firstN(semiText, 40))
	}
	if !strings.Contains(semiText, "4;NULL\r\n") {
		t.Fatalf("NULL literal: %q", firstN(semiText, 60))
	}

	// A cancelled context must fail the export and leave no file.
	cancelCtx, cancel := context.WithCancel(context.Background())
	cancel()
	failPath := filepath.Join(dir, "partial.csv")
	if _, err := conn.Export(cancelCtx, ordered, "csv", failPath, domain.ExportOptions{}); err == nil {
		t.Fatal("export on a cancelled context must fail")
	}
	if _, statErr := os.Stat(failPath); !os.IsNotExist(statErr) {
		t.Fatalf("cancelled export must remove the partial file, stat: %v", statErr)
	}
}

func firstN(text string, n int) string {
	if len(text) > n {
		return text[:n]
	}
	return text
}

func lastN(text string, n int) string {
	if len(text) > n {
		return text[len(text)-n:]
	}
	return text
}
