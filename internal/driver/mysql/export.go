package mysql

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/go-sql-driver/mysql"

	"github.com/ykan821/kingfisher/internal/domain"
	"github.com/ykan821/kingfisher/internal/exportprogress"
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
// defaults and rejects values outside the contract (spec-api §8).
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

// exportCollisionLimit caps the numbered fallback when every suffixed
// name is taken too — a loud failure beats an unbounded search.
const exportCollisionLimit = 100

// createExportFile opens the target for writing without ever
// overwriting: a taken name gets a sequence suffix (base-1.ext, …).
// O_EXCL also keeps two exports racing the same second from clobbering
// each other's file.
func createExportFile(path string) (*os.File, string, error) {
	for attempt := 0; ; attempt++ {
		target := path
		if attempt > 0 {
			if attempt > exportCollisionLimit {
				return nil, "", domain.NewError(domain.ErrCodeDriverQuery,
					nil, "every numbered name is taken: "+path)
			}
			ext := filepath.Ext(path)
			target = fmt.Sprintf("%s-%d%s", strings.TrimSuffix(path, ext), attempt, ext)
		}
		file, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if err == nil {
			return file, target, nil
		}
		if !errors.Is(err, fs.ErrExist) {
			return nil, "", domain.NewError(domain.ErrCodeDriverQuery, nil, err.Error())
		}
	}
}

// Export streams every row matching the spec into path as csv or json.
// The paging path follows the order columns (spec-api §8): an order
// with its primary-key tiebreaker (NOT NULL, unique tuple) keysets
// 1000-row pages; orders where keyset paging is unavailable — no
// order, no primary key, or a nullable order column — run one
// statement and stream it, one snapshot so concurrent writes cannot
// duplicate or skip rows. Any failure removes the partial file. The
// encoding rules are the export contract shared with the frontend
// encoders (spec-api §8).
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
	// A request cursor names a grid page; the export always runs from
	// the top (carrying one would silently export a subset).
	spec.Cursor = nil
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

	var file *os.File
	var target string
	if options.Overwrite {
		// The caller already confirmed the replace (the save dialog);
		// writing in place is the user's explicit instruction.
		created, createErr := os.Create(path)
		if createErr != nil {
			return domain.ExportResult{}, domain.NewError(domain.ErrCodeDriverQuery,
				nil, createErr.Error())
		}
		file, target = created, path
	} else {
		file, target, err = createExportFile(path)
		if err != nil {
			return domain.ExportResult{}, err
		}
	}
	writer := bufio.NewWriterSize(file, 64*1024)

	written, exportErr := exportRows(ctx, conn.db, conn.dsn, spec, format, where, whereArgs, writer, rules)
	if exportErr == nil && format == "json" {
		suffix := "]\n"
		if written > 0 {
			suffix = "\n]\n"
		}
		_, exportErr = writer.WriteString(suffix)
	}
	if exportErr == nil {
		exportErr = writer.Flush()
	}
	if closeErr := file.Close(); exportErr == nil {
		exportErr = closeErr
	}
	if exportErr != nil {
		_ = os.Remove(target)
		return domain.ExportResult{}, exportErr
	}
	return domain.ExportResult{RowsWritten: written, Path: target}, nil
}

// exportBody carries the file-body state shared by the two paging
// paths: the column shape (read from the result set), the resolved
// encoding rules, and the json comma bookkeeping.
type exportBody struct {
	format      string
	rules       exportRules
	columns     []string
	columnTypes []string
	firstRecord bool
}

// begin reads the column shape from the result set and writes the
// prelude: the csv BOM and header line, or the json opening bracket.
func (body *exportBody) begin(rows *sql.Rows, writer *bufio.Writer) error {
	names, types, err := resultShape(rows)
	if err != nil {
		return err
	}
	body.columns, body.columnTypes = names, types
	if body.format == "csv" {
		if body.rules.bom {
			// The BOM makes Windows Excel decode UTF-8 directly.
			if _, err := writer.WriteString("\ufeff"); err != nil {
				return err
			}
		}
		if body.rules.header {
			if err := writeCsvLine(writer, csvLineValues(body.columns, nil, body.rules), body.rules.delimiter); err != nil {
				return err
			}
		}
		return nil
	}
	_, err = writer.WriteString("[")
	return err
}

// writeRow encodes one scanned row into the file body.
func (body *exportBody) writeRow(writer *bufio.Writer, rawValues []sql.RawBytes) error {
	if body.format == "csv" {
		return writeCsvLine(writer, csvLineValues(body.columns, rawValues, body.rules), body.rules.delimiter)
	}
	separator := ""
	if !body.firstRecord {
		separator = ","
	}
	line := fmt.Sprintf("%s\n  %s", separator, jsonRecord(body.columns, body.columnTypes, rawValues, body.rules.indent))
	if _, err := writer.WriteString(line); err != nil {
		return err
	}
	body.firstRecord = false
	return nil
}

// exportRows picks the paging path (spec-api §8) and writes the file
// body; the json closing bracket belongs to the caller.
func exportRows(ctx context.Context, db *sql.DB, cfg *mysql.Config, spec domain.QuerySpec, format, where string, whereArgs []any, writer *bufio.Writer, rules exportRules) (int64, error) {
	keyTerms, stream, err := resolveKeysetKey(ctx, db, spec)
	if err != nil {
		return 0, err
	}
	if stream {
		return exportStream(ctx, db, cfg, spec, format, where, whereArgs, writer, rules)
	}
	// The keyset path pages on the order and its primary-key
	// tiebreaker, so the file rows carry the same deterministic order.
	spec.Order = keyTerms
	return exportKeyset(ctx, db, cfg, spec, format, where, whereArgs, writer, rules)
}

// resolveKeysetKey decides the paging path and resolves the keyset
// key (spec-api §8): the order terms gain a primary-key tiebreaker in
// the first term's direction, making the cursor tuple unique —
// without it, tied key values straddling a page boundary would be
// skipped silently. The stream path runs when there is no order to
// key on, no primary key for the tiebreaker, or any key column is
// nullable.
func resolveKeysetKey(ctx context.Context, db *sql.DB, spec domain.QuerySpec) ([]domain.OrderTerm, bool, error) {
	if len(spec.Order) == 0 {
		return nil, true, nil
	}
	rows, err := db.QueryContext(ctx, `SELECT column_name, is_nullable, column_key
		FROM information_schema.columns
		WHERE table_schema = ? AND table_name = ?
		ORDER BY ordinal_position`, spec.Schema, spec.Table)
	if err != nil {
		err = mapKilled(err)
		if errors.Is(err, context.Canceled) {
			return nil, false, err // see the query funnel: cancellation stays itself
		}
		return nil, false, domain.NewError(domain.ErrCodeDriverQuery, nil, err.Error())
	}
	defer rows.Close()
	type columnMeta struct{ nullable, key string }
	meta := map[string]columnMeta{}
	var primaryKey []string
	for rows.Next() {
		var name, nullable, columnKey string
		if err := rows.Scan(&name, &nullable, &columnKey); err != nil {
			return nil, false, domain.NewError(domain.ErrCodeDriverQuery, nil, err.Error())
		}
		meta[name] = columnMeta{nullable: nullable, key: columnKey}
		if columnKey == "PRI" {
			primaryKey = append(primaryKey, name)
		}
	}
	if err := rows.Err(); err != nil {
		err = mapKilled(err)
		if errors.Is(err, context.Canceled) {
			return nil, false, err // see the query funnel: cancellation stays itself
		}
		return nil, false, domain.NewError(domain.ErrCodeDriverQuery, nil, err.Error())
	}
	if len(primaryKey) == 0 {
		return nil, true, nil
	}

	key := append([]domain.OrderTerm{}, spec.Order...)
	names := orderColumnNames(spec.Order)
	direction := spec.Order[0].Dir
	for _, name := range primaryKey {
		if !slices.Contains(names, name) {
			key = append(key, domain.OrderTerm{Column: name, Dir: direction})
			names = append(names, name)
		}
	}
	for _, name := range names {
		column, known := meta[name]
		if !known || column.nullable == "YES" {
			return nil, true, nil
		}
	}
	return key, false, nil
}

// exportKeyset pages through the matching set with keyset cursors of
// exportPageLimit rows over the order and its tiebreaker. A cursor
// value that
// comes back NULL anyway is a broken contract and fails loudly — there
// is no offset fallback to quietly absorb it.
func exportKeyset(ctx context.Context, db *sql.DB, cfg *mysql.Config, spec domain.QuerySpec, format, where string, whereArgs []any, writer *bufio.Writer, rules exportRules) (int64, error) {
	offset := 0
	written := int64(0)
	progress := exportprogress.Counter(spec.QueryID)
	var body *exportBody
	var keyIndexes []int
	var cursor *domain.Cursor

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

		if body == nil {
			body = &exportBody{format: format, rules: rules, firstRecord: true}
			if err := body.begin(rows, writer); err != nil {
				rows.Close()
				return 0, err
			}
			keyIndexes = orderKeyIndexes(spec.Order, body.columns)
			if keyIndexes == nil {
				rows.Close()
				return 0, domain.NewError(domain.ErrCodeDriverQuery,
					map[string]any{"reason": "order columns missing from the export result"}, "")
			}
		}

		scanArgs, rawValues := rawScanArgs(body.columns)
		keysetOK := true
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
			if err := body.writeRow(writer, rawValues); err != nil {
				rows.Close()
				return 0, err
			}
			count++
			written++
			if progress != nil {
				progress.Add(1)
			}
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
		if !keysetOK || cursorValues == nil {
			return 0, domain.NewError(domain.ErrCodeDriverQuery,
				map[string]any{"reason": "keyset paging is unavailable for the order columns"}, "")
		}
		cursor = &domain.Cursor{Columns: orderColumnNames(spec.Order), Values: cursorValues}
	}
	return written, nil
}

// exportStream writes the matching rows from one unbounded statement —
// a single snapshot, no paging. This is the path for orders where
// keyset paging is unavailable, and for no order at all.
func exportStream(ctx context.Context, db *sql.DB, cfg *mysql.Config, spec domain.QuerySpec, format, where string, whereArgs []any, writer *bufio.Writer, rules exportRules) (int64, error) {
	query, args, err := buildSelect(spec, where, whereArgs, 0, 0)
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
	defer lease.close()
	rows, err := lease.Conn().QueryContext(ctx, query, args...)
	if err != nil {
		err = mapKilled(err)
		if errors.Is(err, context.Canceled) {
			return 0, err // see the query funnel: cancellation stays itself
		}
		return 0, domain.NewError(domain.ErrCodeDriverQuery,
			nil, err.Error())
	}
	defer rows.Close()

	body := &exportBody{format: format, rules: rules, firstRecord: true}
	if err := body.begin(rows, writer); err != nil {
		return 0, err
	}
	scanArgs, rawValues := rawScanArgs(body.columns)
	progress := exportprogress.Counter(spec.QueryID)
	written := int64(0)
	for rows.Next() {
		if err := rows.Scan(scanArgs...); err != nil {
			return 0, fmt.Errorf("mysql: export scan row: %w", err)
		}
		if err := body.writeRow(writer, rawValues); err != nil {
			return 0, err
		}
		written++
		if progress != nil {
			progress.Add(1)
		}
	}
	if err := rows.Err(); err != nil {
		err = mapKilled(err)
		if errors.Is(err, context.Canceled) {
			return 0, err // see the query funnel: cancellation stays itself
		}
		return 0, fmt.Errorf("mysql: export iterate rows: %w", err)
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
