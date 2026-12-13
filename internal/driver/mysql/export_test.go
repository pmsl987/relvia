package mysql

import (
	"bufio"
	"bytes"
	"database/sql"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"golang.org/x/text/encoding/simplifiedchinese"

	"github.com/ykan821/kingfisher/internal/domain"
)

// The export encoding rules are a shared contract with the frontend
// encoders (spec-api §8): these tests pin the Go side, both the
// defaults and the wizard-tunable options.

func defaultRules() exportRules {
	rules, err := resolveExportRules("csv", domain.ExportOptions{})
	if err != nil {
		panic(err)
	}
	return rules
}

func jsonRules(indent bool) exportRules {
	rules, err := resolveExportRules("json", domain.ExportOptions{Indent: indent})
	if err != nil {
		panic(err)
	}
	return rules
}

// TestCreateExportFile pins the collision contract (spec-api §8): a
// taken name is never overwritten — the writer takes the next numbered
// name and reports it, and an exhausted namespace fails loudly.
func TestCreateExportFile(t *testing.T) {
	dir := t.TempDir()
	taken := filepath.Join(dir, "out.csv")
	if err := os.WriteFile(taken, []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}

	file, target, err := createExportFile(taken)
	if err != nil {
		t.Fatalf("a collision must fall through to the numbered name: %v", err)
	}
	file.Close()
	if target != filepath.Join(dir, "out-1.csv") {
		t.Fatalf("want the numbered name, got %q", target)
	}
	if kept, keepErr := os.ReadFile(taken); keepErr != nil || string(kept) != "keep" {
		t.Fatalf("the taken file must stay untouched, read %q (%v)", kept, keepErr)
	}

	// An extension-less name numbers beside itself the same way.
	file, target, err = createExportFile(filepath.Join(dir, "plain"))
	if err != nil {
		t.Fatalf("plain name: %v", err)
	}
	file.Close()
	if target != filepath.Join(dir, "plain") {
		t.Fatalf("a free name must be used as-is, got %q", target)
	}

	// Occupying base-1 through base-100 exhausts the namespace: the
	// search gives up loudly instead of overwriting anything.
	for attempt := 1; attempt <= exportCollisionLimit; attempt++ {
		path := filepath.Join(dir, "out-"+strconv.Itoa(attempt)+".csv")
		if writeErr := os.WriteFile(path, nil, 0o644); writeErr != nil {
			t.Fatal(writeErr)
		}
	}
	if _, _, err := createExportFile(taken); err == nil {
		t.Fatal("an exhausted namespace must fail loudly")
	}
}

func TestCsvCell(t *testing.T) {
	rules := defaultRules()
	cases := []struct {
		name   string
		raw    sql.RawBytes
		dbType string
		want   string
	}{
		{"null is backslash-N", nil, "VARCHAR", `\N`},
		{"empty string stays empty", sql.RawBytes(""), "VARCHAR", ""},
		{"plain text passes through", sql.RawBytes("alpha"), "VARCHAR", "alpha"},
		{"comma is quoted", sql.RawBytes("a,b"), "VARCHAR", `"a,b"`},
		{"quote is doubled", sql.RawBytes(`he said "hi"`), "VARCHAR", `"he said ""hi"""`},
		{"line break is quoted", sql.RawBytes("line1\nline2"), "VARCHAR", "\"line1\nline2\""},
		{"carriage return is quoted", sql.RawBytes("a\r\nb"), "VARCHAR", "\"a\r\nb\""},
		{"formula prefix = is neutralized", sql.RawBytes("=SUM(A1)"), "VARCHAR", `'=SUM(A1)`},
		{"formula prefix + on text is neutralized", sql.RawBytes("+cmd"), "VARCHAR", `'+cmd`},
		{"formula prefix - on text is neutralized", sql.RawBytes("-abc"), "VARCHAR", `'-abc`},
		{"formula prefix @ is neutralized", sql.RawBytes("@x"), "VARCHAR", `'@x`},
		{"negative number stays numeric", sql.RawBytes("-5"), "VARCHAR", "-5"},
		{"positive number stays numeric", sql.RawBytes("+5"), "VARCHAR", "+5"},
		{"negative exponent stays numeric", sql.RawBytes("-5e-3"), "VARCHAR", "-5e-3"},
		{"negative decimal stays numeric", sql.RawBytes("-.5"), "VARCHAR", "-.5"},
		{"blob is the length placeholder", sql.RawBytes("\x00\xff\x01"), "BLOB", "(binary 3 B)"},
		{"placeholder also for VARBINARY", sql.RawBytes("ab"), "VARBINARY", "(binary 2 B)"},
		{"placeholder also for BIT", sql.RawBytes("\x01"), "BIT", "(binary 1 B)"},
	}
	for _, testCase := range cases {
		if got := csvCell(testCase.raw, testCase.dbType, rules); got != testCase.want {
			t.Errorf("%s: got %q, want %q", testCase.name, got, testCase.want)
		}
	}
}

func TestCsvOptionRules(t *testing.T) {
	semicolon, err := resolveExportRules("csv", domain.ExportOptions{
		Delimiter:    ";",
		NullLiteral:  "NULL",
		FormulaGuard: func() *bool { value := false; return &value }(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := csvCell(sql.RawBytes("a;b"), "VARCHAR", semicolon); got != `"a;b"` {
		t.Errorf("semicolon delimiter must quote: %q", got)
	}
	if got := csvCell(sql.RawBytes("a,b"), "VARCHAR", semicolon); got != "a,b" {
		t.Errorf("comma is ordinary under a semicolon delimiter: %q", got)
	}
	if got := csvCell(nil, "VARCHAR", semicolon); got != "NULL" {
		t.Errorf("configured NULL literal: %q", got)
	}
	if got := csvCell(sql.RawBytes("=SUM(A1)"), "VARCHAR", semicolon); got != "=SUM(A1)" {
		t.Errorf("guard off keeps the raw text: %q", got)
	}

	emptyNull, err := resolveExportRules("csv", domain.ExportOptions{NullLiteral: "EMPTY"})
	if err != nil {
		t.Fatal(err)
	}
	if got := csvCell(nil, "VARCHAR", emptyNull); got != "" {
		t.Errorf("EMPTY null literal writes an empty field: %q", got)
	}

	if _, err := resolveExportRules("csv", domain.ExportOptions{Delimiter: "|"}); err == nil {
		t.Error("delimiter outside the contract must be rejected")
	}
	if _, err := resolveExportRules("csv", domain.ExportOptions{NullLiteral: "nil"}); err == nil {
		t.Error("null literal outside the contract must be rejected")
	}
	if _, err := resolveExportRules("csv", domain.ExportOptions{Encoding: "latin1"}); err == nil {
		t.Error("encoding outside the contract must be rejected")
	}
	gbk, err := resolveExportRules("csv", domain.ExportOptions{Encoding: "gbk"})
	if err != nil {
		t.Fatal(err)
	}
	if gbk.encoding != "gbk" || gbk.bom {
		t.Errorf("a GBK file forces the BOM off, got encoding %q bom %v", gbk.encoding, gbk.bom)
	}
	// cell_type is an xlsx option: the other formats ignore it, xlsx
	// rejects values outside the contract.
	if _, err := resolveExportRules("csv", domain.ExportOptions{CellType: "bogus"}); err != nil {
		t.Errorf("csv must ignore cell_type: %v", err)
	}
	if _, err := resolveExportRules("xlsx", domain.ExportOptions{CellType: "bogus"}); err == nil {
		t.Error("cell_type outside the contract must be rejected for xlsx")
	}
}

func TestCsvEscapeHeader(t *testing.T) {
	rules := defaultRules()
	if got := csvEscape("id", rules); got != "id" {
		t.Errorf("header name unescaped: %q", got)
	}
	if got := csvEscape("weird,name", rules); got != `"weird,name"` {
		t.Errorf("header name with delimiter quoted: %q", got)
	}
}

func TestJsonRecordCompact(t *testing.T) {
	columns := []string{"id", "amount", "note", "qty"}
	types := []string{"BIGINT", "DECIMAL", "VARCHAR", "INT"}
	row := []sql.RawBytes{[]byte("9223372036854775807"), []byte("19.99"), nil, []byte("5")}

	want := `{"id":"9223372036854775807","amount":"19.99","note":null,"qty":5}`
	if got := jsonRecord(columns, types, row, jsonRules(false)); got != want {
		t.Fatalf("got %s, want %s", got, want)
	}
}

// Binary columns carry the shared length placeholder in export files,
// not the wire's preview marker (spec-api §8 over §3).
func TestJsonRecordBinaryPlaceholder(t *testing.T) {
	row := []sql.RawBytes{[]byte("\x00\xff"), nil}
	got := jsonRecord([]string{"blob", "name"}, []string{"BLOB", "VARCHAR"}, row, jsonRules(false))
	want := `{"blob":"(binary 2 B)","name":null}`
	if got != want {
		t.Fatalf("got %s, want %s", got, want)
	}
}

// NULL and the empty string must stay distinguishable in both formats.
func TestJsonRecordEmptyStringVsNull(t *testing.T) {
	row := []sql.RawBytes{nil, []byte("")}
	got := jsonRecord([]string{"a", "b"}, []string{"VARCHAR", "VARCHAR"}, row, jsonRules(false))
	want := `{"a":null,"b":""}`
	if got != want {
		t.Fatalf("typing lost: got %s, want %s", got, want)
	}
}

func TestJsonRecordIndented(t *testing.T) {
	row := []sql.RawBytes{[]byte("1"), nil}
	got := jsonRecord([]string{"id", "note"}, []string{"INT", "VARCHAR"}, row, jsonRules(true))
	want := "{\n    \"id\": 1,\n    \"note\": null\n  }"
	if got != want {
		t.Fatalf("indented record: got %q, want %q", got, want)
	}
}

// escape_non_ascii rewrites string text to all-ASCII: BMP runes as
// \uXXXX, astral runes as surrogate pairs (spec-api §8).
func TestJsonRecordAsciiEscape(t *testing.T) {
	rules, err := resolveExportRules("json", domain.ExportOptions{EscapeNonAscii: true})
	if err != nil {
		t.Fatal(err)
	}
	row := []sql.RawBytes{[]byte("中文\U0001D11E")}
	got := jsonRecord([]string{"名"}, []string{"VARCHAR"}, row, rules)
	want := `{"\u540d":"\u4e2d\u6587\ud834\udd1e"}`
	if got != want {
		t.Fatalf("got %s, want %s", got, want)
	}
}

// The json sink's two shapes: compact is NDJSON — adjacent complete
// records, no wrapper — and indented is the record array (spec-api
// §8).
func TestJsonSinkShapes(t *testing.T) {
	columns := []string{"a"}
	types := []string{"INT"}
	rows := [][]sql.RawBytes{{sql.RawBytes("1")}, {sql.RawBytes("2")}}
	write := func(rules exportRules) string {
		var buffer bytes.Buffer
		sink := &jsonSink{writer: bufio.NewWriter(&buffer), rules: rules, firstRecord: true}
		if err := sink.begin(columns, types); err != nil {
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
		return buffer.String()
	}
	if got, want := write(jsonRules(false)), "{\"a\":1}\n{\"a\":2}\n"; got != want {
		t.Errorf("NDJSON: got %q, want %q", got, want)
	}
	if got, want := write(jsonRules(true)), "[\n  {\n    \"a\": 1\n  },\n  {\n    \"a\": 2\n  }\n]\n"; got != want {
		t.Errorf("indented array: got %q, want %q", got, want)
	}
}

// The GBK target encodes the stream and fails the write on text
// outside the charset — no replacement byte takes its place (spec-api
// §8).
func TestCsvSinkGbk(t *testing.T) {
	rules, err := resolveExportRules("csv", domain.ExportOptions{Encoding: "gbk"})
	if err != nil {
		t.Fatal(err)
	}
	var buffer bytes.Buffer
	sink := &csvSink{writer: bufio.NewWriter(&buffer), rules: rules}
	if err := sink.writeString("中文,普通\r\n"); err != nil {
		t.Fatalf("GBK-encodable text must pass: %v", err)
	}
	if err := sink.finish(); err != nil {
		t.Fatal(err)
	}
	decoded, err := simplifiedchinese.GBK.NewDecoder().String(buffer.String())
	if err != nil {
		t.Fatal(err)
	}
	if decoded != "中文,普通\r\n" {
		t.Errorf("round trip: got %q", decoded)
	}
	if err := sink.writeString("🚫"); err == nil {
		t.Error("text outside the charset must fail the write")
	}
}
