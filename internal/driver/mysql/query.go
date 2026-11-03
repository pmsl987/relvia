package mysql

import (
	"context"
	"database/sql"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/ykan821/kingfisher/internal/domain"
	"github.com/ykan821/kingfisher/internal/filter"
)

// defaultPageLimit applies when the request leaves the limit unset.
const defaultPageLimit = 100

// Query executes one bounded, structured query. Cell encoding follows
// spec-api §3: values that would lose precision in JavaScript (BIGINT,
// DECIMAL) travel as strings; date-times keep database display format.
func (conn *Conn) Query(ctx context.Context, spec domain.QuerySpec) (domain.Result, error) {
	if spec.Schema == "" || spec.Table == "" {
		return domain.Result{}, domain.NewError(domain.ErrCodeRpcBadParams,
			map[string]any{"reason": "schema and table are required"}, "")
	}
	var where string
	var args []any
	if raw := strings.TrimSpace(spec.Where); raw != "" {
		where = raw // verbatim; channel controls see QuerySpec.Where
	} else {
		var err error
		where, args, err = filter.RenderMySQL(spec.Filter)
		if err != nil {
			return domain.Result{}, err
		}
	}

	limit := spec.Page.Limit
	if limit <= 0 {
		limit = defaultPageLimit
	}
	if limit > domain.MaxPageLimit {
		limit = domain.MaxPageLimit
	}
	offset := spec.Page.Offset
	if offset < 0 {
		offset = 0
	}

	query, args, err := buildSelect(spec, where, args, limit, offset)
	if err != nil {
		return domain.Result{}, err
	}

	started := time.Now()
	rows, err := conn.db.QueryContext(ctx, query, args...)
	if err != nil {
		return domain.Result{}, domain.NewError("query.failed",
			map[string]any{"table": spec.Table}, err.Error())
	}
	defer rows.Close()

	result, err := collectRows(rows, int64(limit), int64(offset), time.Since(started).Milliseconds())
	if err != nil {
		return domain.Result{}, err
	}
	result.Sql = query
	if spec.IncludeTotal {
		total, err := conn.countRows(ctx, spec, where, args)
		if err != nil {
			return domain.Result{}, err
		}
		result.Total = &total
	}
	return result, nil
}

// buildSelect assembles the final statement from a resolved WHERE. With
// a cursor the OFFSET window becomes a keyset predicate: `(a, b) > (?, ?)`
// positions the next page at the sort index instead of rescanning and
// discarding offset rows — deep pages cost the same as the first one.
func buildSelect(spec domain.QuerySpec, where string, whereArgs []any, limit, offset int) (string, []any, error) {
	args := whereArgs
	if spec.Cursor != nil {
		if len(spec.Order) == 0 {
			return "", nil, domain.NewError(domain.ErrCodeRpcBadParams,
				map[string]any{"reason": "cursor requires order"}, "")
		}
		if len(spec.Cursor.Columns) == 0 || len(spec.Cursor.Columns) != len(spec.Cursor.Values) {
			return "", nil, domain.NewError(domain.ErrCodeRpcBadParams,
				map[string]any{"reason": "cursor columns and values must be non-empty and aligned"}, "")
		}
		for _, value := range spec.Cursor.Values {
			if value == nil {
				return "", nil, domain.NewError(domain.ErrCodeRpcBadParams,
					map[string]any{"reason": "cursor values must not be null"}, "")
			}
		}
		// The comparison direction follows the first ORDER BY term; a
		// mixed-direction prefix is the caller's contract, not checked here.
		comparison := ">"
		if spec.Order[0].Dir == domain.SortDesc {
			comparison = "<"
		}
		quoted := make([]string, len(spec.Cursor.Columns))
		placeholders := make([]string, len(spec.Cursor.Values))
		for index, column := range spec.Cursor.Columns {
			quoted[index] = filter.QuoteIdent(column)
			placeholders[index] = "?"
		}
		predicate := fmt.Sprintf("(%s) %s (%s)",
			strings.Join(quoted, ", "), comparison, strings.Join(placeholders, ", "))
		if where != "" {
			// Parenthesized: the raw WHERE may contain OR at its top level.
			predicate = "(" + where + ") AND " + predicate
		}
		where = predicate
		args = append(args, spec.Cursor.Values...)
		offset = 0
	}

	query := fmt.Sprintf("SELECT %s FROM %s.%s",
		columnList(spec.Columns),
		filter.QuoteIdent(spec.Schema), filter.QuoteIdent(spec.Table))
	if where != "" {
		query += " WHERE " + where
	}
	if orderBy := orderList(spec.Order); orderBy != "" {
		query += " ORDER BY " + orderBy
	}
	if offset == 0 {
		query += fmt.Sprintf(" LIMIT %d", limit)
	} else {
		query += fmt.Sprintf(" LIMIT %d OFFSET %d", limit, offset)
	}
	return query, args, nil
}

func columnList(columns []string) string {
	if len(columns) == 0 {
		return "*"
	}
	quoted := make([]string, len(columns))
	for index, column := range columns {
		quoted[index] = filter.QuoteIdent(column)
	}
	return strings.Join(quoted, ", ")
}

func orderList(order []domain.OrderTerm) string {
	if len(order) == 0 {
		return ""
	}
	terms := make([]string, len(order))
	for index, term := range order {
		dir := "ASC"
		if term.Dir == domain.SortDesc {
			dir = "DESC"
		}
		terms[index] = filter.QuoteIdent(term.Column) + " " + dir
	}
	return strings.Join(terms, ", ")
}

func (conn *Conn) countRows(ctx context.Context, spec domain.QuerySpec, where string, args []any) (int64, error) {
	query := fmt.Sprintf("SELECT COUNT(*) FROM %s.%s",
		filter.QuoteIdent(spec.Schema), filter.QuoteIdent(spec.Table))
	if where != "" {
		query += " WHERE " + where
	}
	var total int64
	if err := conn.db.QueryRowContext(ctx, query, args...).Scan(&total); err != nil {
		return 0, domain.NewError("query.failed",
			map[string]any{"table": spec.Table}, err.Error())
	}
	return total, nil
}

func collectRows(rows *sql.Rows, limit, offset, elapsedMs int64) (domain.Result, error) {
	columnTypes, err := rows.ColumnTypes()
	if err != nil {
		return domain.Result{}, fmt.Errorf("mysql: column types: %w", err)
	}
	columnNames, err := rows.Columns()
	if err != nil {
		return domain.Result{}, fmt.Errorf("mysql: column names: %w", err)
	}

	columns := make([]domain.ResultColumn, len(columnNames))
	scanArgs := make([]any, len(columnNames))
	rawValues := make([]sql.RawBytes, len(columnNames))
	for index := range columnNames {
		nullable, _ := columnTypes[index].Nullable()
		columns[index] = domain.ResultColumn{
			Name:     columnNames[index],
			Type:     columnTypes[index].DatabaseTypeName(),
			Nullable: nullable,
		}
		scanArgs[index] = &rawValues[index]
	}

	rowList := make([][]any, 0, limit)
	for rows.Next() {
		if err := rows.Scan(scanArgs...); err != nil {
			return domain.Result{}, fmt.Errorf("mysql: scan row: %w", err)
		}
		row := make([]any, len(columnNames))
		for index, raw := range rawValues {
			row[index] = encodeCell(raw, columnTypes[index].DatabaseTypeName())
		}
		rowList = append(rowList, row)
	}
	if err := rows.Err(); err != nil {
		return domain.Result{}, fmt.Errorf("mysql: iterate rows: %w", err)
	}

	return domain.Result{
		Columns:   columns,
		Rows:      rowList,
		Page:      domain.Page{Offset: int(offset), Limit: int(limit)},
		ElapsedMs: elapsedMs,
	}, nil
}

// encodeCell applies the wire cell-encoding rules by database type.
func encodeCell(raw sql.RawBytes, databaseType string) any {
	if raw == nil {
		return nil
	}
	switch databaseType {
	// BIGINT may exceed JavaScript's safe integer range: keep as string.
	case "BIGINT", "BIGINT UNSIGNED":
		return string(raw)
	// DECIMAL keeps exact decimal representation as string.
	case "DECIMAL", "NUMERIC", "DECIMAL UNSIGNED":
		return string(raw)
	// Integer types fit the safe range: emit JSON numbers.
	case "TINYINT", "SMALLINT", "MEDIUMINT", "INT",
		"TINYINT UNSIGNED", "SMALLINT UNSIGNED", "MEDIUMINT UNSIGNED", "INT UNSIGNED",
		"YEAR":
		if value, err := strconv.ParseInt(string(raw), 10, 64); err == nil {
			return value
		}
		return string(raw)
	case "FLOAT", "DOUBLE":
		if value, err := strconv.ParseFloat(string(raw), 64); err == nil {
			return value
		}
		return string(raw)
	// Date/time arrives in MySQL display format via RawBytes; pass through.
	case "DATE", "DATETIME", "TIMESTAMP", "TIME":
		return string(raw)
	// Binary payload preview encoding is not defined yet (spec-api §3).
	case "BINARY", "VARBINARY", "BLOB", "TINYBLOB", "MEDIUMBLOB", "LONGBLOB", "BIT":
		return nil
	default:
		return string(raw)
	}
}
