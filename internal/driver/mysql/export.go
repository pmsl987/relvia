package mysql

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"

	"github.com/go-sql-driver/mysql"

	"github.com/ykan821/kingfisher/internal/domain"
)

// exportPageLimit is the fetch batch of the export loop: rows stream to
// the file page by page, so memory use stays at one page regardless of
// the matching set size.
const exportPageLimit = 1000

// exportRules are the resolved encoding choices of one export run.
type exportRules struct {
	delimiter    string
	nullLiteral  string
	formulaGuard bool
	bom          bool
	header       bool
	indent       bool
}

// resolveExportRules layers the request options over the quick-path
// defaults and rejects values outside the contract (spec-api §10).
func resolveExportRules(options domain.ExportOptions) (exportRules, error) {
	rules := exportRules{delimiter: ",", nullLiteral: `\N`, formulaGuard: true, bom: true, header: true}
	if options.Delimiter != "" {
		switch options.Delimiter {
		case ",", ";", "\t":
			rules.delimiter = options.Delimiter
		default:
			return rules, domain.NewError(domain.ErrCodeRpcBadParams,
				map[string]any{"reason": "delimiter must be one of , ; or tab"}, "")
		}
	}
	if options.NullLiteral != "" {
		switch options.NullLiteral {
		case `\N`, "NULL":
			rules.nullLiteral = options.NullLiteral
		case "EMPTY":
			rules.nullLiteral = ""
		default:
			return rules, domain.NewError(domain.ErrCodeRpcBadParams,
				map[string]any{"reason": "null_literal must be one of \\N, NULL, EMPTY"}, "")
		}
	}
	if options.FormulaGuard != nil {
		rules.formulaGuard = *options.FormulaGuard
	}
	if options.Bom != nil {
		rules.bom = *options.Bom
	}
	if options.Header != nil {
		rules.header = *options.Header
	}
	rules.indent = options.Indent
	return rules, nil
}

// Export streams every row matching the spec into path as csv or json.
// Paging mirrors the query channel: keyset cursor pages while the order
// columns carry no NULL, offset windows otherwise. Any failure removes
// the partial file. The encoding rules are the export contract shared
// with the frontend encoders (spec-api §10).
func (conn *Conn) Export(ctx context.Context, spec domain.QuerySpec, format, path string, options domain.ExportOptions) (domain.ExportResult, error) {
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
	rules, err := resolveExportRules(options)
	if err != nil {
		return domain.ExportResult{}, err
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
		return domain.ExportResult{}, domain.NewError(domain.ErrCodeDriverQuery,
			nil, err.Error())
	}
	writer := bufio.NewWriterSize(file, 64*1024)

	written, exportErr := exportRows(ctx, conn.db, conn.dsn, spec, format, where, whereArgs, writer, rules)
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
func exportRows(ctx context.Context, db *sql.DB, cfg *mysql.Config, spec domain.QuerySpec, format, where string, whereArgs []any, writer *bufio.Writer, rules exportRules) (int64, error) {
	offset := 0
	written := int64(0)
	var columns, columnTypes []string
	var keyIndexes []int
	var cursor *domain.Cursor
	firstRecord := true

	// Each page runs on its own watched lease; the deferred close only
	// covers early returns — the steady path closes at the page end.
	var pageLease *watchedLease
	defer func() {
		if pageLease != nil {
			pageLease.close()
		}
	}()

	for {
		pageSpec := spec
		pageSpec.Cursor = cursor
		pageSpec.IncludeTotal = false
		pageSpec.Page = domain.Page{Offset: offset, Limit: exportPageLimit}
		query, args, err := buildSelect(pageSpec, where, whereArgs, exportPageLimit, offset)
		if err != nil {
			return 0, err
		}
		lease, err := leaseWatched(ctx, db, cfg)
		if err != nil {
			if errors.Is(err, context.Canceled) {
				return 0, err // see the query funnel: cancellation stays itself
			}
			return 0, domain.NewError(domain.ErrCodeDriverQuery,
				nil, err.Error())
		}
		pageLease = lease
		rows, err := lease.Conn().QueryContext(ctx, query, args...)
		if err != nil {
			err = mapKilled(err)
			if errors.Is(err, context.Canceled) {
				return 0, err // see the query funnel: cancellation stays itself
			}
			return 0, domain.NewError(domain.ErrCodeDriverQuery,
				nil, err.Error())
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
				if rules.bom {
					// The BOM makes Windows Excel decode UTF-8 directly.
					if _, err := writer.WriteString("\ufeff"); err != nil {
						rows.Close()
						return 0, err
					}
				}
				if rules.header {
					if err := writeCsvLine(writer, csvLineValues(columns, nil, rules), rules.delimiter); err != nil {
						rows.Close()
						return 0, err
					}
				}
			} else {
				_, err = writer.WriteString("[")
				if err != nil {
					rows.Close()
					return 0, err
				}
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
				if err := writeCsvLine(writer, csvLineValues(columns, rawValues, rules), rules.delimiter); err != nil {
					rows.Close()
					return 0, err
				}
			} else {
				separator := ""
				if !firstRecord {
					separator = ","
				}
				line := fmt.Sprintf("%s\n  %s", separator, jsonRecord(columns, columnTypes, rawValues, rules.indent))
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
			err = mapKilled(err)
			if errors.Is(err, context.Canceled) {
				return 0, err // see the query funnel: cancellation stays itself
			}
			return 0, fmt.Errorf("mysql: export iterate rows: %w", err)
		}
		rows.Close()

		pageLease.close()
		pageLease = nil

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

// csvLineValues renders one line's cells: NULL cells (rawValues nil
// entries) become the configured NULL literal, header cells (rawValues
// nil slice) pass through as text.
func csvLineValues(columns []string, rawValues []sql.RawBytes, rules exportRules) []string {
	cells := make([]string, len(columns))
	for index := range columns {
		if rawValues != nil {
			cells[index] = csvCell(rawValues[index], rules)
		} else {
			cells[index] = csvEscape(columns[index], rules)
		}
	}
	return cells
}

func writeCsvLine(writer *bufio.Writer, cells []string, delimiter string) error {
	_, err := fmt.Fprintf(writer, "%s\r\n", strings.Join(cells, delimiter))
	return err
}

// csvCell applies the CSV cell rule to one database cell: SQL NULL is
// the configured NULL literal, everything else is the raw display text.
func csvCell(raw sql.RawBytes, rules exportRules) string {
	if raw == nil {
		return rules.nullLiteral
	}
	return csvEscape(string(raw), rules)
}

func csvEscape(text string, rules exportRules) string {
	if rules.formulaGuard && text != "" && strings.ContainsRune("=+-@", rune(text[0])) && !numericLiteral.MatchString(text) {
		text = "'" + text
	}
	return csvQuoted(text, rules)
}

// csvQuoted applies the shared quoting rule: text containing the
// delimiter, a quote, or a line break is quoted with doubled quotes
// (RFC 4180).
func csvQuoted(text string, rules exportRules) string {
	if strings.ContainsAny(text, rules.delimiter+"\"\r\n") {
		text = `"` + strings.ReplaceAll(text, `"`, `""`) + `"`
	}
	return text
}

// numericLiteral matches a signed number: a numeric literal can never
// open a formula, and the guard's quote would turn the cell into text.
// Shared with the frontend encoders — the export encoding contract.
var numericLiteral = regexp.MustCompile(`^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$`)

// jsonRecord assembles one record with the column order preserved and
// values typed by the wire cell-encoding rules (spec-api §3); manual
// assembly because map marshalling sorts keys alphabetically. Compact
// records sit on one line; indented records spread one field per line.
func jsonRecord(columns, columnTypes []string, rawValues []sql.RawBytes, indent bool) string {
	var builder strings.Builder
	if indent {
		builder.WriteString("{\n")
	} else {
		builder.WriteByte('{')
	}
	for index, column := range columns {
		if index > 0 {
			if indent {
				builder.WriteString(",\n")
			} else {
				builder.WriteByte(',')
			}
		}
		name, _ := json.Marshal(column)
		if indent {
			builder.WriteString("    ")
		}
		builder.Write(name)
		if indent {
			builder.WriteString(": ")
		} else {
			builder.WriteByte(':')
		}
		value, _ := json.Marshal(encodeCell(rawValues[index], columnTypes[index]))
		builder.Write(value)
	}
	if indent {
		builder.WriteString("\n  }")
	} else {
		builder.WriteByte('}')
	}
	return builder.String()
}
