package mysql

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	_ "github.com/go-sql-driver/mysql"

	"github.com/ykan821/kingfisher/internal/domain"
)

// TestExportIntegration verifies the export writer against a real
// MySQL: multi-page keyset streaming, the shared encoding rules, the
// stream path when the order column carries NULLs or is absent, and
// partial-file cleanup on cancelled runs (pre-cancelled and
// mid-stream). Set KF_TEST_MYSQL_DSN to run.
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
			// The NULL fixture uses the bare keyword — the quoting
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
	// n: the first 1500 rows carry a NULL sort key — keyset paging is
	// unavailable on a nullable order, so the export must run the
	// stream path and still deliver every row.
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
	csvResult, err := conn.Export(ctx, ordered, "csv", csvPath, domain.ExportOptions{}, nil)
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
	jsonResult, err := conn.Export(ctx, ordered, "json", jsonPath, domain.ExportOptions{}, nil)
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

	// Order column with NULLs: keyset paging is unavailable on a
	// nullable order — the export must run the stream path and still
	// deliver every row.
	nullableOrder := domain.QuerySpec{
		Schema: schema, Table: "n",
		Order: []domain.OrderTerm{{Column: "k", Dir: domain.SortAsc}, {Column: "id", Dir: domain.SortAsc}},
	}
	nullableResult, err := conn.Export(ctx, nullableOrder, "csv", filepath.Join(dir, "n.csv"), domain.ExportOptions{}, nil)
	if err != nil {
		t.Fatalf("nullable-order export: %v", err)
	}
	if nullableResult.RowsWritten != 2500 {
		t.Fatalf("nullable-order export lost rows: %d", nullableResult.RowsWritten)
	}

	// No order at all: no keyset key exists — the stream path must
	// deliver every row of the keyless scan, json included.
	noOrder := domain.QuerySpec{Schema: schema, Table: "n"}
	noOrderResult, err := conn.Export(ctx, noOrder, "csv", filepath.Join(dir, "n-unordered.csv"), domain.ExportOptions{}, nil)
	if err != nil || noOrderResult.RowsWritten != 2500 {
		t.Fatalf("no-order export: %+v %v", noOrderResult, err)
	}
	noOrderJson, err := conn.Export(ctx, noOrder, "json", filepath.Join(dir, "n-unordered.json"), domain.ExportOptions{}, nil)
	if err != nil || noOrderJson.RowsWritten != 2500 {
		t.Fatalf("no-order json export: %+v %v", noOrderJson, err)
	}
	noOrderJsonBody, jsonErr := os.ReadFile(filepath.Join(dir, "n-unordered.json"))
	if jsonErr != nil {
		t.Fatal(jsonErr)
	}
	noOrderJsonText := string(noOrderJsonBody)
	if !strings.HasPrefix(noOrderJsonText, "[\n  {\"id\":") || !strings.HasSuffix(noOrderJsonText, "}\n]\n") {
		t.Fatalf("streamed json must be the record array, got %q … %q",
			firstN(noOrderJsonText, 20), lastN(noOrderJsonText, 12))
	}
	if got := strings.Count(noOrderJsonText, "\n  {\"id\":"); got != 2500 {
		t.Fatalf("want 2500 streamed json records, got %d", got)
	}

	// The overwrite clause is the caller's confirmed replace: the
	// pre-existing file is written in place, not numbered.
	preExisting := filepath.Join(dir, "overwrite.csv")
	if writeErr := os.WriteFile(preExisting, []byte("old"), 0o644); writeErr != nil {
		t.Fatal(writeErr)
	}
	overwritten, err := conn.Export(ctx, ordered, "csv", preExisting, domain.ExportOptions{Overwrite: true}, nil)
	if err != nil || overwritten.RowsWritten != 2500 || overwritten.Path != preExisting {
		t.Fatalf("overwrite export: %+v %v", overwritten, err)
	}
	if overwriteBody, readErr := os.ReadFile(preExisting); readErr != nil ||
		!strings.HasPrefix(string(overwriteBody), "\ufeffid,name\r\n") {
		t.Fatalf("overwrite must replace the old content in place, got %q err %v",
			firstN(string(overwriteBody), 20), readErr)
	}

	// NOTE: the temp-path browser channel lives one layer up
	// (internal/service/query): the service turns an empty path into a
	// server-side temp file plus a one-shot download token; the driver
	// never sees an empty path.

	// A mid-stream cancel: the keyless export runs one unbounded
	// statement; once the file shows its first flushed buffer the run
	// is cancelled — the context error surfaces and the partial file
	// is removed.
	exec("CREATE TABLE `" + schema + "`.big (id BIGINT PRIMARY KEY)")
	exec("SET SESSION cte_max_recursion_depth = 5000000")
	// Three million rows: the export must still be mid-run when the
	// cancel lands, even on a fast local loopback.
	exec(fmt.Sprintf("INSERT INTO `%s`.big (id) WITH RECURSIVE seq AS (SELECT 1 AS id"+
		" UNION ALL SELECT id + 1 FROM seq WHERE id < 3000000) SELECT id FROM seq", schema))
	bigPath := filepath.Join(dir, "big.csv")
	bigCtx, cancelBig := context.WithCancel(context.Background())
	bigDone := make(chan error, 1)
	go func() {
		_, exportErr := conn.Export(bigCtx, domain.QuerySpec{Schema: schema, Table: "big"},
			"csv", bigPath, domain.ExportOptions{}, nil)
		bigDone <- exportErr
	}()
	deadline := time.Now().Add(30 * time.Second)
	for {
		if info, statErr := os.Stat(bigPath); statErr == nil && info.Size() > 0 {
			break
		}
		if time.Now().After(deadline) {
			cancelBig()
			t.Fatal("the streamed file never showed its first flush")
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancelBig()
	if exportErr := <-bigDone; !errors.Is(exportErr, context.Canceled) {
		t.Fatalf("mid-stream cancel must surface the context error, got %v", exportErr)
	}
	if _, statErr := os.Stat(bigPath); !os.IsNotExist(statErr) {
		t.Fatalf("cancelled stream must remove the partial file, stat: %v", statErr)
	}

	// An empty match set yields a header-only CSV and an empty json array.
	none := ordered
	none.Where = "1 = 0"
	emptyCsv, err := conn.Export(ctx, none, "csv", filepath.Join(dir, "empty.csv"), domain.ExportOptions{}, nil)
	if err != nil || emptyCsv.RowsWritten != 0 {
		t.Fatalf("empty csv export: %+v %v", emptyCsv, err)
	}
	emptyCsvBody, _ := os.ReadFile(filepath.Join(dir, "empty.csv"))
	if string(emptyCsvBody) != "\ufeffid,name\r\n" {
		t.Fatalf("empty csv must be the header line only, got %q", string(emptyCsvBody))
	}
	emptyJson, err := conn.Export(ctx, none, "json", filepath.Join(dir, "empty.json"), domain.ExportOptions{}, nil)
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
	}, nil)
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

	// A non-unique NOT NULL order without the key in its terms: the
	// driver appends the primary-key tiebreaker — tied
	// values straddling page boundaries must neither skip nor repeat
	// rows. (Runs last: the added column would change the exact-header
	// assertions above.)
	exec("ALTER TABLE `" + schema + "`.t ADD COLUMN grp INT NOT NULL DEFAULT 7")
	tiebreaker := domain.QuerySpec{
		Schema: schema, Table: "t",
		Order: []domain.OrderTerm{{Column: "grp", Dir: domain.SortAsc}},
	}
	tiebreakerResult, err := conn.Export(ctx, tiebreaker, "csv", filepath.Join(dir, "tiebreaker.csv"), domain.ExportOptions{}, nil)
	if err != nil || tiebreakerResult.RowsWritten != 2500 {
		t.Fatalf("tiebreaker keyset export: %+v %v", tiebreakerResult, err)
	}
	tiebreakerBody, err := os.ReadFile(filepath.Join(dir, "tiebreaker.csv"))
	if err != nil {
		t.Fatal(err)
	}
	idSum := int64(0)
	idCount := 0
	for index, line := range strings.Split(strings.TrimRight(string(tiebreakerBody), "\r\n"), "\r\n") {
		if index == 0 {
			continue // the header line
		}
		id, parseErr := strconv.ParseInt(strings.SplitN(line, ",", 2)[0], 10, 64)
		if parseErr != nil {
			t.Fatalf("tiebreaker export row %d: %v (%q)", index, parseErr, line)
		}
		idSum += id
		idCount++
	}
	// 2500 distinct ids summing to 1+…+2500: a skipped or duplicated
	// boundary row breaks either number.
	if idCount != 2500 || idSum != 3126250 {
		t.Fatalf("tiebreaker keyset must deliver each row exactly once (count %d, sum %d)", idCount, idSum)
	}

	// A cancelled context must fail the export and leave no file.
	cancelCtx, cancel := context.WithCancel(context.Background())
	cancel()
	failPath := filepath.Join(dir, "partial.csv")
	if _, err := conn.Export(cancelCtx, ordered, "csv", failPath, domain.ExportOptions{}, nil); err == nil {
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
