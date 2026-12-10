package mysql

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"

	"github.com/xuri/excelize/v2"

	"github.com/ykan821/kingfisher/internal/domain"
)

// The xlsx writer contract (spec-api §8 导出编码): typed cells, literal
// text, an empty cell for NULL, and the binary placeholder.

func xlsxRules(cellType string) exportRules {
	rules, err := resolveExportRules("xlsx", domain.ExportOptions{CellType: cellType})
	if err != nil {
		panic(err)
	}
	return rules
}

func TestXlsxSheetName(t *testing.T) {
	cases := []struct{ table, want string }{
		{"users", "users"},
		{`back\slash`, "backslash"},
		{"brack[et]", "bracket"},
		{"", xlsxDefaultSheet},
	}
	for _, testCase := range cases {
		if got := xlsxSheetName(testCase.table); got != testCase.want {
			t.Errorf("table %q: got sheet %q, want %q", testCase.table, got, testCase.want)
		}
	}
	long := ""
	for len(long) < 40 {
		long += "a"
	}
	if got := xlsxSheetName(long); len([]rune(got)) != xlsxSheetNameLimit {
		t.Errorf("a long name must cap at %d characters, got %d", xlsxSheetNameLimit, len([]rune(got)))
	}
}

func TestXlsxCell(t *testing.T) {
	numeric := xlsxRules("numeric")
	text := xlsxRules("text")
	cases := []struct {
		name     string
		raw      sql.RawBytes
		database string
		rules    exportRules
		want     any
	}{
		{"NULL is an empty cell", nil, "INT", numeric, nil},
		{"INT becomes a number", sql.RawBytes("5"), "INT", numeric, int64(5)},
		{"DOUBLE becomes a number", sql.RawBytes("19.5"), "DOUBLE", numeric, 19.5},
		{"BIGINT stays a string", sql.RawBytes("9223372036854775807"), "BIGINT", numeric, "9223372036854775807"},
		{"DECIMAL stays a string", sql.RawBytes("19.99"), "DECIMAL", numeric, "19.99"},
		{"unparsable text stays text", sql.RawBytes("oops"), "INT", numeric, "oops"},
		{"text mode keeps INT a string", sql.RawBytes("5"), "INT", text, "5"},
		{"blob is the length placeholder", sql.RawBytes("\x00\xff\x01\x02"), "BLOB", numeric, "(binary 4 B)"},
		{"blob placeholder also in text mode", sql.RawBytes("ab"), "VARBINARY", text, "(binary 2 B)"},
	}
	for _, testCase := range cases {
		got := xlsxCell(testCase.raw, testCase.database, testCase.rules)
		if got != testCase.want {
			t.Errorf("%s: got %v (%T), want %v (%T)", testCase.name, got, got, testCase.want, testCase.want)
		}
	}
}

// TestXlsxSinkRoundTrip writes a small workbook through the sink and
// reads it back: the sheet is named after the table, every text cell
// — a formula-looking one included — is a literal inline string, and
// the typed columns carry numbers.
func TestXlsxSinkRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "users.xlsx")
	file, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	sink, err := newXlsxSink(file, xlsxRules("numeric"), "users")
	if err != nil {
		t.Fatal(err)
	}
	columns := []string{"id", "name", "note", "amount", "payload"}
	types := []string{"INT", "VARCHAR", "VARCHAR", "DECIMAL", "BLOB"}
	rows := [][]sql.RawBytes{
		{[]byte("5"), []byte("=SUM(A1)"), nil, []byte("19.99"), []byte("\x00\xff")},
		{[]byte("7"), []byte("alpha"), []byte("a,b"), nil, []byte("ab")},
	}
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
	sink.discard()
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}

	book, err := excelize.OpenFile(path)
	if err != nil {
		t.Fatalf("the workbook must open: %v", err)
	}
	defer book.Close()
	sheet := book.GetSheetName(0)
	if sheet != "users" {
		t.Fatalf("the sheet is named after the table, got %q", sheet)
	}
	got, err := book.GetRows(sheet)
	if err != nil {
		t.Fatal(err)
	}
	want := [][]string{
		{"id", "name", "note", "amount", "payload"},
		{"5", "=SUM(A1)", "", "19.99", "(binary 2 B)"},
		{"7", "alpha", "a,b", "", "(binary 2 B)"},
	}
	if len(got) != len(want) {
		t.Fatalf("got %d rows, want %d", len(got), len(want))
	}
	for rowIndex := range want {
		for colIndex := range want[rowIndex] {
			if got[rowIndex][colIndex] != want[rowIndex][colIndex] {
				t.Errorf("row %d col %d: got %q, want %q", rowIndex, colIndex, got[rowIndex][colIndex], want[rowIndex][colIndex])
			}
		}
	}
	// The formula-looking text must be a literal string, not a formula.
	if formula, _ := book.GetCellFormula(sheet, "B2"); formula != "" {
		t.Errorf("a text cell must not carry a formula, got %q", formula)
	}
	if cellType, _ := book.GetCellType(sheet, "B2"); cellType != excelize.CellTypeInlineString {
		t.Errorf("text must be stored as an inline string, got %v", cellType)
	}
	if cellType, _ := book.GetCellType(sheet, "A2"); cellType != excelize.CellTypeUnset {
		t.Errorf("a numeric-mode INT must be a number cell (no type attribute), got %v", cellType)
	}
}

// A cell outside the header must never overwrite an earlier row: the
// stream writer addresses rows by sequence, and a slipped index would
// shift every following row.
func TestXlsxSinkRowAddressing(t *testing.T) {
	path := filepath.Join(t.TempDir(), "seq.xlsx")
	file, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	sink, err := newXlsxSink(file, xlsxRules("numeric"), "seq")
	if err != nil {
		t.Fatal(err)
	}
	if err := sink.begin([]string{"a", "b"}, []string{"INT", "INT"}); err != nil {
		t.Fatal(err)
	}
	for _, value := range []string{"1", "2", "3"} {
		if err := sink.row([]sql.RawBytes{[]byte(value), []byte(value)}); err != nil {
			t.Fatal(err)
		}
	}
	if err := sink.finish(); err != nil {
		t.Fatal(err)
	}
	sink.discard()
	_ = file.Close()

	book, err := excelize.OpenFile(path)
	if err != nil {
		t.Fatal(err)
	}
	defer book.Close()
	rows, err := book.GetRows(book.GetSheetName(0))
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 4 || rows[3][0] != "3" {
		t.Fatalf("three data rows must land on rows 2..4, got %v", rows)
	}
}
