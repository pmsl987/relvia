package mysql

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"strings"

	"github.com/ykan821/kingfisher/internal/domain"
)

// exportPageLimit is the fetch batch of the export loop: rows stream to
// the file page by page, so memory use stays at one page regardless of
// the matching set size.
const exportPageLimit = 1000

// Export streams every row matching the spec into path as csv or json.
// Paging mirrors the query channel: keyset cursor pages while the order
// columns carry no NULL, offset windows otherwise. Any failure removes
// the partial file. The encoding rules are the export contract shared
// with the frontend encoders (spec-api "Export encoding").
func (conn *Conn) Export(ctx context.Context, spec domain.QuerySpec, format, path string) (domain.ExportResult, error) {
	if format != "csv" && format != "json" {
		return domain.ExportResult{}, domain.NewError(domain.ErrCodeRpcBadParams,
			map[string]any{"reason": "format must be csv or json"}, "")
	}
	if path == "" {
		return domain.ExportResult{}, domain.NewError(domain.ErrCodeRpcBadParams,
			map[string]any{"reason": "path is required"}, "")
	}
	if spec.Schema == "" || spec.Table == "" {
		return domain.ExportResult{}, domain.NewError(domain.ErrCodeRpcBadParams,
			map[string]any{"reason": "schema and table are required"}, "")
	}

	var where string
	var whereArgs []any
	if raw := strings.TrimSpace(spec.Where); raw != "" {
		where = raw
	} else {
		var err error
		where, whereArgs, err = renderFilter(spec.Filter)
		if err != nil {
			return domain.ExportResult{}, err
		}
	}

	file, err := os.Create(path)
	if err != nil {
		return domain.ExportResult{}, domain.NewError("query.failed",
			map[string]any{"reason": "cannot create file", "path": path}, err.Error())
	}
	writer := bufio.NewWriterSize(file, 64*1024)

	written, exportErr := exportRows(ctx, conn.db, spec, format, where, whereArgs, writer)
	if exportErr == nil {
		exportErr = writer.Flush()
	}
	if closeErr := file.Close(); exportErr == nil {
		exportErr = closeErr
	}
	if exportErr != nil {
		_ = os.Remove(path)
		return domain.ExportResult{}, exportErr
	}
	return domain.ExportResult{RowsWritten: written}, nil
}

// exportRows pages through the matching set and writes the encoded
// file body. Keyset pages follow the order columns; a NULL in the key
// columns (or an order column missing from the result) falls back to
// offset windows positioned by the rows already written.
func exportRows(ctx context.Context, db *sql.DB, spec domain.QuerySpec, format, where string, whereArgs []any, writer *bufio.Writer) (int64, error) {
	offset := 0
	written := int64(0)
	var columns, columnTypes []string
	var keyIndexes []int
	var cursor *domain.Cursor
	firstRecord := true

	for {
		pageSpec := spec
		pageSpec.Cursor = cursor
		pageSpec.IncludeTotal = false
		pageSpec.Page = domain.Page{Offset: offset, Limit: exportPageLimit}
		query, args, err := buildSelect(pageSpec, where, whereArgs, exportPageLimit, offset)
		if err != nil {
			return 0, err
		}
		rows, err := db.QueryContext(ctx, query, args...)
		if err != nil {
			return 0, domain.NewError("query.failed",
				map[string]any{"table": spec.Table}, err.Error())
		}

		if columns == nil {
			names, types, err := resultShape(rows)
			if err != nil {
				rows.Close()
				return 0, err
			}
			columns, columnTypes = names, types
			keyIndexes = orderKeyIndexes(spec.Order, columns)
			if format == "csv" {
				// The BOM makes Windows Excel decode UTF-8 directly.
				if _, err := writer.WriteString("\ufeff"); err != nil {
					rows.Close()
					return 0, err
				}
				err = writeCsvLine(writer, csvLineValues(columns, nil))
			} else {
				_, err = writer.WriteString("[")
			}
			if err != nil {
				rows.Close()
				return 0, err
			}
		}

		scanArgs, rawValues := rawScanArgs(columns)
		keysetOK := keyIndexes != nil
		var cursorValues []any
		count := 0
		for rows.Next() {
			if err := rows.Scan(scanArgs...); err != nil {
				rows.Close()
				return 0, fmt.Errorf("mysql: export scan row: %w", err)
			}
			if keysetOK {
				values, ok := keysetValues(keyIndexes, rawValues)
				if ok {
					cursorValues = values
				} else {
					keysetOK = false
				}
			}
			if format == "csv" {
				if err := writeCsvLine(writer, csvLineValues(columns, rawValues)); err != nil {
					rows.Close()
					return 0, err
				}
			} else {
				separator := ""
				if !firstRecord {
					separator = ","
				}
				line := fmt.Sprintf("%s\n  %s", separator, jsonRecord(columns, columnTypes, rawValues))
				if _, err := writer.WriteString(line); err != nil {
					rows.Close()
					return 0, err
				}
				firstRecord = false
			}
			count++
			written++
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return 0, fmt.Errorf("mysql: export iterate rows: %w", err)
		}
		rows.Close()

		if count < exportPageLimit {
			break
		}
		if keysetOK && cursorValues != nil {
			cursor = &domain.Cursor{Columns: orderColumnNames(spec.Order), Values: cursorValues}
		} else {
			cursor = nil
			offset = int(written)
		}
	}

	if format == "json" {
		suffix := "]\n"
		if written > 0 {
			suffix = "\n]\n"
		}
		if _, err := writer.WriteString(suffix); err != nil {
			return 0, err
		}
	}
	return written, nil
}

// resultShape reads the column names and database type names of a
// result set.
func resultShape(rows *sql.Rows) ([]string, []string, error) {
	columnTypes, err := rows.ColumnTypes()
	if err != nil {
		return nil, nil, fmt.Errorf("mysql: column types: %w", err)
	}
	names, err := rows.Columns()
	if err != nil {
		return nil, nil, fmt.Errorf("mysql: column names: %w", err)
	}
	types := make([]string, len(columnTypes))
	for index, columnType := range columnTypes {
		types[index] = columnType.DatabaseTypeName()
	}
	return names, types, nil
}

// rawScanArgs prepares a RawBytes scan slice for the column count.
func rawScanArgs(columns []string) ([]any, []sql.RawBytes) {
	rawValues := make([]sql.RawBytes, len(columns))
	scanArgs := make([]any, len(columns))
	for index := range columns {
		scanArgs[index] = &rawValues[index]
	}
	return scanArgs, rawValues
}

// orderKeyIndexes maps each order term to its result column index; nil
// when an order column is absent from the result (keyset paging
// impossible).
func orderKeyIndexes(order []domain.OrderTerm, columns []string) []int {
	if len(order) == 0 {
		return nil
	}
	indexes := make([]int, len(order))
	for termIndex, term := range order {
		found := -1
		for columnIndex, name := range columns {
			if name == term.Column {
				found = columnIndex
				break
			}
		}
		if found == -1 {
			return nil
		}
		indexes[termIndex] = found
	}
	return indexes
}

func orderColumnNames(order []domain.OrderTerm) []string {
	names := make([]string, len(order))
	for index, term := range order {
		names[index] = term.Column
	}
	return names
}

// keysetValues copies a row's order-column cells as cursor values; ok
// is false when any of them is NULL (the row constructor comparison
// would silently drop rows).
func keysetValues(keyIndexes []int, rawValues []sql.RawBytes) ([]any, bool) {
	values := make([]any, len(keyIndexes))
	for index, keyIndex := range keyIndexes {
		if rawValues[keyIndex] == nil {
			return nil, false
		}
		values[index] = string(rawValues[keyIndex])
	}
	return values, true
}

// csvLineValues renders one line's cells: NULL cells (rawValues nil)
// become \N, header cells (rawValues nil slice) pass through as text.
func csvLineValues(columns []string, rawValues []sql.RawBytes) []string {
	cells := make([]string, len(columns))
	for index := range columns {
		if rawValues != nil {
			cells[index] = csvCell(rawValues[index])
		} else {
			cells[index] = csvEscape(columns[index])
		}
	}
	return cells
}

func writeCsvLine(writer *bufio.Writer, cells []string) error {
	_, err := fmt.Fprintf(writer, "%s\r\n", strings.Join(cells, ","))
	return err
}

// csvCell applies the CSV cell rule to one database cell: SQL NULL is
// the literal \N, everything else is the raw display text.
func csvCell(raw sql.RawBytes) string {
	if raw == nil {
		return `\N`
	}
	return csvEscape(string(raw))
}

// csvEscape applies the shared CSV rules: a leading = + - @ gains a '
// prefix (spreadsheet formula injection), and text containing the
// separator, a quote, or a line break is quoted with doubled quotes
// (RFC 4180).
func csvEscape(text string) string {
	if text != "" && strings.ContainsRune("=+-@", rune(text[0])) {
		text = "'" + text
	}
	if strings.ContainsAny(text, ",\"\r\n") {
		text = `"` + strings.ReplaceAll(text, `"`, `""`) + `"`
	}
	return text
}

// jsonRecord assembles one record with the column order preserved and
// values typed by the wire cell-encoding rules (spec-api §3); manual
// assembly because map marshalling sorts keys alphabetically.
func jsonRecord(columns, columnTypes []string, rawValues []sql.RawBytes) string {
	var builder strings.Builder
	builder.WriteByte('{')
	for index, column := range columns {
		if index > 0 {
			builder.WriteByte(',')
		}
		name, _ := json.Marshal(column)
		builder.Write(name)
		builder.WriteByte(':')
		value, _ := json.Marshal(encodeCell(rawValues[index], columnTypes[index]))
		builder.Write(value)
	}
	builder.WriteByte('}')
	return builder.String()
}
