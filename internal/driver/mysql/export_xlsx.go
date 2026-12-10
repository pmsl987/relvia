package mysql

import (
	"database/sql"
	"fmt"
	"os"
	"strconv"
	"strings"

	"github.com/xuri/excelize/v2"
)

// The xlsx writer (spec-api §8 导出编码): one worksheet named after
// the table, a header line of literal column names, and one sheet row
// per matching record through the shared paging loop. Text is stored
// as literal strings — the stream writer has no formula path, so a
// leading "=" can never execute and no formula guard is needed.

const (
	// xlsxDefaultSheet is the fresh book's sheet name, kept when the
	// table name cannot become a legal sheet name.
	xlsxDefaultSheet = "Sheet1"
	// xlsxSheetNameLimit is Excel's sheet-name cap in characters.
	xlsxSheetNameLimit = 31
)

// xlsxSheetName cleans the table name into a legal sheet name: the
// sheet-illegal characters drop, the name caps at 31 characters, and
// an empty result falls back to the default sheet.
func xlsxSheetName(table string) string {
	name := strings.Map(func(char rune) rune {
		if strings.ContainsRune(`[]:*?/\`, char) {
			return -1
		}
		return char
	}, table)
	if name == "" {
		return xlsxDefaultSheet
	}
	if runes := []rune(name); len(runes) > xlsxSheetNameLimit {
		name = string(runes[:xlsxSheetNameLimit])
	}
	return name
}

// xlsxSink writes the workbook through the excelize stream writer: the
// rows spool to temp files, so memory stays at one page like the text
// writers. finish flushes the spool and serializes the book into the
// export file.
type xlsxSink struct {
	file    *os.File
	rules   exportRules
	book    *excelize.File
	stream  *excelize.StreamWriter
	columns []string
	types   []string
	written int
	dropped bool
}

func newXlsxSink(file *os.File, rules exportRules, table string) (*xlsxSink, error) {
	book := excelize.NewFile()
	sheet := xlsxDefaultSheet
	wanted := xlsxSheetName(table)
	if wanted != xlsxDefaultSheet {
		if err := book.SetSheetName(xlsxDefaultSheet, wanted); err == nil {
			sheet = wanted
		}
	}
	stream, err := book.NewStreamWriter(sheet)
	if err != nil {
		_ = book.Close()
		return nil, err
	}
	return &xlsxSink{file: file, rules: rules, book: book, stream: stream}, nil
}

// begin writes the header line; the header row is part of the xlsx
// contract (there is no header option on this format).
func (sink *xlsxSink) begin(columns, columnTypes []string) error {
	sink.columns, sink.types = columns, columnTypes
	cells := make([]any, len(columns))
	for index, column := range columns {
		cells[index] = column
	}
	if err := sink.stream.SetRow("A1", cells); err != nil {
		return err
	}
	sink.written = 1
	return nil
}

func (sink *xlsxSink) row(rawValues []sql.RawBytes) error {
	sink.written++
	cells := make([]any, len(rawValues))
	for index, raw := range rawValues {
		cells[index] = xlsxCell(raw, sink.types[index], sink.rules)
	}
	cell, err := excelize.CoordinatesToCellName(1, sink.written)
	if err != nil {
		return err
	}
	return sink.stream.SetRow(cell, cells)
}

func (sink *xlsxSink) finish() error {
	if err := sink.stream.Flush(); err != nil {
		return err
	}
	_, err := sink.book.WriteTo(sink.file)
	return err
}

// discard releases the book's temp spool files; it runs on every
// settle, after finish or instead of it.
func (sink *xlsxSink) discard() {
	if sink.dropped {
		return
	}
	sink.dropped = true
	_ = sink.book.Close()
}

// xlsxCell renders one database cell for the sheet: NULL is an empty
// cell, binary columns are the length placeholder (spec-api §8), and
// the numeric mode follows the wire cell-encoding set (spec-api §3):
// plain integers and float/double become number cells, while BIGINT
// and DECIMAL stay strings — a sheet number is an IEEE double, so a
// value past 2^53 or a decimal would lose digits on the way in.
// Everything else is literal text.
func xlsxCell(raw sql.RawBytes, databaseType string, rules exportRules) any {
	if raw == nil {
		return nil
	}
	switch databaseType {
	case "BINARY", "VARBINARY", "BLOB", "TINYBLOB", "MEDIUMBLOB", "LONGBLOB", "BIT":
		return fmt.Sprintf("(binary %d B)", len(raw))
	}
	if rules.cellType == "numeric" {
		switch databaseType {
		case "TINYINT", "SMALLINT", "MEDIUMINT", "INT",
			"UNSIGNED TINYINT", "UNSIGNED SMALLINT", "UNSIGNED MEDIUMINT", "UNSIGNED INT",
			"YEAR":
			if value, err := strconv.ParseInt(string(raw), 10, 64); err == nil {
				return value
			}
		case "FLOAT", "DOUBLE":
			if value, err := strconv.ParseFloat(string(raw), 64); err == nil {
				return value
			}
		}
	}
	return string(raw)
}
