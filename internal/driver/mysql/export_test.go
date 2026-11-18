package mysql

import (
	"database/sql"
	"testing"
)

// The export encoding rules are a shared contract with the frontend
// encoders (spec-api "Export encoding"): these tests pin the Go side.

func TestCsvCell(t *testing.T) {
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
		{"formula prefix + is neutralized", sql.RawBytes("+cmd"), `'+cmd`},
		{"formula prefix - is neutralized", sql.RawBytes("-5"), `'-5`},
		{"formula prefix @ is neutralized", sql.RawBytes("@x"), `'@x`},
		{"empty string gets no formula prefix", sql.RawBytes(""), ""},
	}
	for _, testCase := range cases {
		if got := csvCell(testCase.raw); got != testCase.want {
			t.Errorf("%s: got %q, want %q", testCase.name, got, testCase.want)
		}
	}
}

func TestCsvEscape(t *testing.T) {
	if got := csvEscape("id"); got != "id" {
		t.Errorf("header name unescaped: %q", got)
	}
	if got := csvEscape("weird,name"); got != `"weird,name"` {
		t.Errorf("header name with comma quoted: %q", got)
	}
}

func TestJsonRecord(t *testing.T) {
	columns := []string{"id", "amount", "note", "qty"}
	types := []string{"BIGINT", "DECIMAL", "VARCHAR", "INT"}
	row := []sql.RawBytes{[]byte("9223372036854775807"), []byte("19.99"), nil, []byte("5")}

	want := `{"id":"9223372036854775807","amount":"19.99","note":null,"qty":5}`
	if got := jsonRecord(columns, types, row); got != want {
		t.Fatalf("got %s, want %s", got, want)
	}
}

// NULL and the empty string must stay distinguishable in both formats.
func TestJsonRecordEmptyStringVsNull(t *testing.T) {
	row := []sql.RawBytes{nil, []byte("")}
	got := jsonRecord([]string{"a", "b"}, []string{"VARCHAR", "VARCHAR"}, row)
	want := `{"a":null,"b":""}`
	if got != want {
		t.Fatalf("typing lost: got %s, want %s", got, want)
	}
}
