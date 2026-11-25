package mysql

import (
	"database/sql"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

// The export encoding rules are a shared contract with the frontend
// encoders (spec-api §10): these tests pin the Go side, both the
// defaults and the wizard-tunable options.

func defaultRules() exportRules {
	rules, err := resolveExportRules(domain.ExportOptions{})
	if err != nil {
		panic(err)
	}
	return rules
}

func TestCsvCell(t *testing.T) {
	rules := defaultRules()
	cases := []struct {
		name string
		raw  sql.RawBytes
		want string
	}{
		{"null is backslash-N", nil, `\N`},
		{"empty string stays empty", sql.RawBytes(""), ""},
		{"plain text passes through", sql.RawBytes("alpha"), "alpha"},
		{"comma is quoted", sql.RawBytes("a,b"), `"a,b"`},
		{"quote is doubled", sql.RawBytes(`he said "hi"`), `"he said ""hi"""`},
		{"line break is quoted", sql.RawBytes("line1\nline2"), "\"line1\nline2\""},
		{"carriage return is quoted", sql.RawBytes("a\r\nb"), "\"a\r\nb\""},
		{"formula prefix = is neutralized", sql.RawBytes("=SUM(A1)"), `'=SUM(A1)`},
		{"formula prefix + on text is neutralized", sql.RawBytes("+cmd"), `'+cmd`},
		{"formula prefix - on text is neutralized", sql.RawBytes("-abc"), `'-abc`},
		{"formula prefix @ is neutralized", sql.RawBytes("@x"), `'@x`},
		{"negative number stays numeric", sql.RawBytes("-5"), "-5"},
		{"positive number stays numeric", sql.RawBytes("+5"), "+5"},
		{"negative exponent stays numeric", sql.RawBytes("-5e-3"), "-5e-3"},
		{"negative decimal stays numeric", sql.RawBytes("-.5"), "-.5"},
	}
	for _, testCase := range cases {
		if got := csvCell(testCase.raw, rules); got != testCase.want {
			t.Errorf("%s: got %q, want %q", testCase.name, got, testCase.want)
		}
	}
}

func TestCsvOptionRules(t *testing.T) {
	semicolon, err := resolveExportRules(domain.ExportOptions{
		Delimiter:    ";",
		NullLiteral:  "NULL",
		FormulaGuard: func() *bool { value := false; return &value }(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := csvCell(sql.RawBytes("a;b"), semicolon); got != `"a;b"` {
		t.Errorf("semicolon delimiter must quote: %q", got)
	}
	if got := csvCell(sql.RawBytes("a,b"), semicolon); got != "a,b" {
		t.Errorf("comma is ordinary under a semicolon delimiter: %q", got)
	}
	if got := csvCell(nil, semicolon); got != "NULL" {
		t.Errorf("configured NULL literal: %q", got)
	}
	if got := csvCell(sql.RawBytes("=SUM(A1)"), semicolon); got != "=SUM(A1)" {
		t.Errorf("guard off keeps the raw text: %q", got)
	}

	emptyNull, err := resolveExportRules(domain.ExportOptions{NullLiteral: "EMPTY"})
	if err != nil {
		t.Fatal(err)
	}
	if got := csvCell(nil, emptyNull); got != "" {
		t.Errorf("EMPTY null literal writes an empty field: %q", got)
	}

	if _, err := resolveExportRules(domain.ExportOptions{Delimiter: "|"}); err == nil {
		t.Error("delimiter outside the contract must be rejected")
	}
	if _, err := resolveExportRules(domain.ExportOptions{NullLiteral: "nil"}); err == nil {
		t.Error("null literal outside the contract must be rejected")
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
	if got := jsonRecord(columns, types, row, false); got != want {
		t.Fatalf("got %s, want %s", got, want)
	}
}

// NULL and the empty string must stay distinguishable in both formats.
func TestJsonRecordEmptyStringVsNull(t *testing.T) {
	row := []sql.RawBytes{nil, []byte("")}
	got := jsonRecord([]string{"a", "b"}, []string{"VARCHAR", "VARCHAR"}, row, false)
	want := `{"a":null,"b":""}`
	if got != want {
		t.Fatalf("typing lost: got %s, want %s", got, want)
	}
}

func TestJsonRecordIndented(t *testing.T) {
	row := []sql.RawBytes{[]byte("1"), nil}
	got := jsonRecord([]string{"id", "note"}, []string{"INT", "VARCHAR"}, row, true)
	want := "{\n    \"id\": 1,\n    \"note\": null\n  }"
	if got != want {
		t.Fatalf("indented record: got %q, want %q", got, want)
	}
}
