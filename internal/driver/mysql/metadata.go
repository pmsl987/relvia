package mysql

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"net"
	"strconv"
	"strings"

	"github.com/ykan821/relvia/internal/domain"
)

// wrapQueryError classifies a failed pool query so the client gets a
// stable code instead of rpc.internal: a dial failure names the
// endpoint, everything else passes through as the raw reason.
func (conn *Conn) wrapQueryError(err error) error {
	var opErr *net.OpError
	if errors.As(err, &opErr) && opErr.Op == "dial" {
		return domain.NewError(domain.ErrCodeDriverDial,
			map[string]any{"host": conn.host, "port": conn.port}, err.Error())
	}
	return domain.NewError(domain.ErrCodeDriverQuery,
		nil, err.Error())
}

// classifyQueryError normalizes a failed watched statement: a killed
// statement reads as its context outcome, and cancellation escapes as
// the context error itself — the query service maps it to
// query.cancelled. Everything surviving classifies through
// wrapQueryError.
func (conn *Conn) classifyQueryError(err error) error {
	err = mapKilled(err)
	if errors.Is(err, context.Canceled) {
		return err
	}
	return conn.wrapQueryError(err)
}

// catalogExecutor is the query surface shared by *sql.DB and *sql.Conn,
// so one catalog read serves both the pinned structure connection and
// the pool the info panel reads through.
type catalogExecutor interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// showCreateTable reads the table's CREATE statement verbatim — the one
// spelling behind the export's DDL section, the index definition-order
// scan, the SRID attributes, and the check enforcement. The result
// row's second column is the statement (the first names the table;
// MariaDB appends a third); reading it by position keeps one shape
// across all of them. Cancellation stays itself (see the query
// funnel); every other failure classifies through wrapQueryError.
func (conn *Conn) showCreateTable(ctx context.Context, exec catalogExecutor, schema, table string) (string, error) {
	rows, err := exec.QueryContext(ctx,
		"SHOW CREATE TABLE "+quoteIdent(schema)+"."+quoteIdent(table))
	if err != nil {
		return "", conn.classifyQueryError(err)
	}
	defer rows.Close()
	if !rows.Next() {
		err = rows.Err()
		if err == nil {
			err = domain.NewError(domain.ErrCodeDriverQuery,
				map[string]any{"reason": "the table's CREATE statement did not come back"}, "")
		}
		return "", err
	}
	columns, err := rows.Columns()
	if err != nil {
		return "", conn.wrapQueryError(err)
	}
	scan := make([]sql.RawBytes, len(columns))
	args := make([]any, len(columns))
	for index := range scan {
		args[index] = &scan[index]
	}
	if err := rows.Scan(args...); err != nil {
		return "", conn.wrapQueryError(err)
	}
	if len(scan) < 2 || scan[1] == nil {
		return "", domain.NewError(domain.ErrCodeDriverQuery,
			map[string]any{"reason": "the CREATE statement column is missing"}, "")
	}
	return string(scan[1]), nil
}

// Schemas lists every schema on the server, system schemas included;
// ordering and grouping of system schemas is a frontend concern.
func (conn *Conn) Schemas(ctx context.Context) ([]domain.Schema, error) {
	rows, err := conn.db.QueryContext(ctx,
		`SELECT schema_name FROM information_schema.schemata ORDER BY schema_name`)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	schemas := make([]domain.Schema, 0)
	for rows.Next() {
		var schema domain.Schema
		if err := rows.Scan(&schema.Name); err != nil {
			return nil, fmt.Errorf("mysql: scan schema: %w", err)
		}
		schemas = append(schemas, schema)
	}
	return schemas, rows.Err()
}

// tableKindOf maps the catalog's table_type word onto the domain kind;
// anything but the base-table word reads as a view.
func tableKindOf(tableType string) domain.TableKind {
	if tableType == "BASE TABLE" {
		return domain.TableKindTable
	}
	return domain.TableKindView
}

// Tables lists tables and views of one schema with estimated row counts.
func (conn *Conn) Tables(ctx context.Context, schema string) ([]domain.TableMeta, error) {
	rows, err := conn.db.QueryContext(ctx, `
		SELECT table_name, table_type, table_rows
		FROM information_schema.tables
		WHERE table_schema = ?
		ORDER BY table_name`, schema)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	tables := make([]domain.TableMeta, 0)
	for rows.Next() {
		var name, tableType string
		var rowsEst *int64 // views report NULL
		if err := rows.Scan(&name, &tableType, &rowsEst); err != nil {
			return nil, fmt.Errorf("mysql: scan table: %w", err)
		}
		kind := tableKindOf(tableType)
		var estimated int64
		if rowsEst != nil {
			estimated = *rowsEst
		}
		tables = append(tables, domain.TableMeta{
			Schema: schema, Name: name, Kind: kind, RowsEst: estimated,
		})
	}
	return tables, rows.Err()
}

// TableNames reads every schema's tables and views in one statement.
// Only name-ish columns read here: a statistics column (table_rows and
// friends) makes MySQL ≤5.7 open every table against its engine and
// churn the table cache, so the listing must not select one.
func (conn *Conn) TableNames(ctx context.Context) ([]domain.TableName, error) {
	rows, err := conn.db.QueryContext(ctx, `
		SELECT table_schema, table_name, table_type
		FROM information_schema.tables
		ORDER BY table_schema, table_name`)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	names := make([]domain.TableName, 0)
	for rows.Next() {
		var schema, name, tableType string
		if err := rows.Scan(&schema, &name, &tableType); err != nil {
			return nil, fmt.Errorf("mysql: scan table name: %w", err)
		}
		names = append(names, domain.TableName{
			Schema: schema, Name: name, Kind: tableKindOf(tableType),
		})
	}
	return names, rows.Err()
}

// Columns lists columns of one table in definition order.
func (conn *Conn) Columns(ctx context.Context, schema, table string) ([]domain.ColumnMeta, error) {
	rows, err := conn.db.QueryContext(ctx, `
		SELECT column_name, column_type, is_nullable, column_key, column_comment,
		       column_default, extra, character_set_name, collation_name
		FROM information_schema.columns
		WHERE table_schema = ? AND table_name = ?
		ORDER BY ordinal_position`, schema, table)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	columns := make([]domain.ColumnMeta, 0)
	for rows.Next() {
		var name, columnType, nullable, key, extra string
		var comment, defaultValue, charset, collation sql.NullString
		if err := rows.Scan(&name, &columnType, &nullable, &key, &comment, &defaultValue,
			&extra, &charset, &collation); err != nil {
			return nil, fmt.Errorf("mysql: scan column: %w", err)
		}
		var def *string
		if defaultValue.Valid {
			def = &defaultValue.String
		}
		columns = append(columns, domain.ColumnMeta{
			Name:           name,
			Type:           columnType,
			Nullable:       nullable == "YES",
			IsPrimary:      key == "PRI",
			Comment:        comment.String,
			Default:        def,
			InsertRequired: columnInsertRequired(nullable == "YES", def, extra),
			ColumnKey:      key,
			Extra:          extra,
			Charset:        charset.String,
			Collation:      collation.String,
		})
	}
	return columns, rows.Err()
}

// columnInsertRequired reports whether an INSERT that omits the column
// fails: NOT NULL, no declared default, and none of the server's
// implicit escapes. Extra markers exempt a column — auto_increment
// fills its own value, GENERATED covers expression defaults and
// generated columns (an INSERT may always omit those, supplying a
// value is rejected), "on update" implies an implicit
// CURRENT_TIMESTAMP. The markers err toward false: a missed flag
// costs one server round trip on apply, a false one mislabels every
// row the editor ever shows.
func columnInsertRequired(nullable bool, defaultValue *string, extra string) bool {
	if nullable || defaultValue != nil {
		return false
	}
	if strings.Contains(extra, "auto_increment") ||
		strings.Contains(extra, "GENERATED") ||
		strings.Contains(extra, "on update") {
		return false
	}
	return true
}

// freshStatsConn takes a dedicated connection for the reads that hit
// the 8.0 dynamic-statistics cache (information_schema_stats_expiry,
// default a full day): the auto-increment counter moves with every
// insert — this client's or any other client's — and the cached read
// keeps serving the value computed at priming time, so the info panel
// and the options echo lag the table. The SET is best-effort — 5.7 and
// MariaDB lack the variable and carry no cache, so the
// unknown-variable failure is the tolerant case; a dead connection
// surfaces on the reads that follow. The release restores the session
// value before the connection returns to the pool: the pool's other
// reads keep the server's own caching policy, and a schema-wide list
// landing on this connection pays no live-stats cost.
func (conn *Conn) freshStatsConn(ctx context.Context) (*sql.Conn, func(), error) {
	sqlConn, err := conn.db.Conn(ctx)
	if err != nil {
		return nil, nil, conn.wrapQueryError(err)
	}
	_, _ = sqlConn.ExecContext(ctx, "SET SESSION information_schema_stats_expiry = 0")
	release := func() {
		// DEFAULT puts the session value back on the global value — the
		// server's own policy, whatever a DBA set it to.
		_, _ = sqlConn.ExecContext(context.Background(),
			"SET SESSION information_schema_stats_expiry = DEFAULT")
		_ = sqlConn.Close()
	}
	return sqlConn, release, nil
}

// TableInfo returns the statistics and indexes of one table or view.
// The property pairs mirror what the server reports — display names
// in the server's own wording, raw values, empties dropped — so the
// client is a dumb renderer and new stats need only a query column
// here.
func (conn *Conn) TableInfo(ctx context.Context, schema, table string) (domain.TableInfo, error) {
	var info domain.TableInfo
	var kind string
	var engine, rowFormat, collation, comment, createdAt, updatedAt, charset sql.NullString
	var rowsEst, dataLength, indexLength *int64 // views report NULL
	// The counter is BIGINT UNSIGNED and can sit past int64's ceiling;
	// as CHAR it scans clean.
	var autoIncrement sql.NullString
	statsConn, release, err := conn.freshStatsConn(ctx)
	if err != nil {
		return info, err
	}
	defer release()
	err = statsConn.QueryRowContext(ctx, `
		SELECT t.table_type, t.engine, t.row_format, t.table_rows, t.data_length, t.index_length,
		       CAST(t.auto_increment AS CHAR), t.table_collation, t.table_comment,
		       DATE_FORMAT(t.create_time, '%Y-%m-%d %H:%i:%s'),
		       DATE_FORMAT(t.update_time, '%Y-%m-%d %H:%i:%s'),
		       c.character_set_name
		FROM information_schema.tables t
		LEFT JOIN information_schema.collations c
		  ON c.collation_name = t.table_collation
		WHERE t.table_schema = ? AND t.table_name = ?`, schema, table).
		Scan(&kind, &engine, &rowFormat, &rowsEst, &dataLength, &indexLength,
			&autoIncrement, &collation, &comment, &createdAt, &updatedAt, &charset)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			err = fmt.Errorf("table not found: %s.%s", schema, table)
		}
		return info, conn.wrapQueryError(err)
	}

	info = domain.TableInfo{
		Schema:     schema,
		Name:       table,
		Kind:       domain.TableKindTable,
		Properties: make([]domain.Property, 0, 12),
		Indexes:    make([]domain.IndexMeta, 0),
	}
	if kind != "BASE TABLE" {
		info.Kind = domain.TableKindView
	}

	// Order is presentation: identity first, then storage, then
	// bookkeeping. The filter is uniform — any empty value drops.
	int64Text := func(value *int64) string {
		if value == nil {
			return ""
		}
		return strconv.FormatInt(*value, 10)
	}
	// Byte stats keep the raw count first and gain a readable size.
	byteText := func(value *int64) string {
		if value == nil {
			return ""
		}
		units := []string{"B", "KB", "MB", "GB", "TB"}
		size := float64(*value)
		unit := 0
		for size >= 1024 && unit < len(units)-1 {
			size /= 1024
			unit++
		}
		text := strconv.FormatFloat(size, 'f', 1, 64)
		if size == math.Trunc(size) {
			text = strconv.FormatInt(int64(size), 10)
		}
		return fmt.Sprintf("%d (%s %s)", *value, text, units[unit])
	}
	for _, property := range []domain.Property{
		{Name: "Kind", Value: string(info.Kind)},
		{Name: "Engine", Value: engine.String},
		{Name: "Row format", Value: rowFormat.String},
		{Name: "Rows", Value: int64Text(rowsEst)},
		{Name: "Data length", Value: byteText(dataLength)},
		{Name: "Index length", Value: byteText(indexLength)},
		{Name: "Auto increment", Value: autoIncrement.String},
		{Name: "Charset", Value: charset.String},
		{Name: "Collation", Value: collation.String},
		{Name: "Create time", Value: createdAt.String},
		{Name: "Update time", Value: updatedAt.String},
		{Name: "Comment", Value: comment.String},
	} {
		if property.Value != "" {
			info.Properties = append(info.Properties, property)
		}
	}

	modern, err := conn.modernStatisticsColumns(ctx)
	if err != nil {
		return domain.TableInfo{}, err
	}
	// The 8.0-only columns (is_visible, expression) get fixed defaults
	// on the legacy read (5.7 / MariaDB: always visible, no functional
	// parts) so one scan shape serves both versions.
	statsQuery := `SELECT index_name, non_unique, index_type, column_name, cardinality,
		       sub_part, collation, NULL, 'YES', index_comment
		FROM information_schema.statistics
		WHERE table_schema = ? AND table_name = ?
		ORDER BY index_name, seq_in_index`
	if modern {
		statsQuery = `SELECT index_name, non_unique, index_type, column_name, cardinality,
		       sub_part, collation, expression, is_visible, index_comment
		FROM information_schema.statistics
		WHERE table_schema = ? AND table_name = ?
		ORDER BY index_name, seq_in_index`
	}
	rows, err := statsConn.QueryContext(ctx, statsQuery, schema, table)
	if err != nil {
		return domain.TableInfo{}, conn.wrapQueryError(err)
	}
	defer rows.Close()

	for rows.Next() {
		var name, indexType, visible string
		var column sql.NullString
		var nonUnique int
		var cardinality sql.NullInt64
		var subPart sql.NullInt64
		var direction, expression, comment sql.NullString
		if err := rows.Scan(&name, &nonUnique, &indexType, &column, &cardinality,
			&subPart, &direction, &expression, &visible, &comment); err != nil {
			return domain.TableInfo{}, fmt.Errorf("mysql: scan index column: %w", err)
		}
		// A functional key part reports no column (true NULL or the
		// string "NULL" depending on the build) — it contributes no
		// Columns entry.
		part := domain.IndexPartMeta{Desc: direction.Valid && direction.String == "D"}
		if column.Valid && column.String != "NULL" && column.String != "" {
			part.Column = column.String
			if subPart.Valid && subPart.Int64 != 0 {
				part.Prefix = int(subPart.Int64)
			}
		} else {
			part.Expression = expression.String
		}
		// One row per indexed column; the leading column's cardinality
		// (the first row, seq 1) is the index-level estimate shown by
		// SHOW INDEX — keep it only once, on the group's first row.
		columns := make([]string, 0, 2)
		if part.Column != "" {
			columns = append(columns, part.Column)
		}
		if len(info.Indexes) == 0 || info.Indexes[len(info.Indexes)-1].Name != name {
			var leading *int64
			if cardinality.Valid {
				value := cardinality.Int64
				leading = &value
			}
			info.Indexes = append(info.Indexes, domain.IndexMeta{
				Name: name, Columns: columns, Unique: nonUnique == 0,
				Kind: indexKindWord(indexType), Cardinality: leading,
				Parts:     []domain.IndexPartMeta{part},
				Invisible: visible == "NO",
				Comment:   comment.String,
			})
			continue
		}
		index := &info.Indexes[len(info.Indexes)-1]
		if part.Column != "" {
			index.Columns = append(index.Columns, part.Column)
		}
		index.Parts = append(index.Parts, part)
	}
	if err := rows.Err(); err != nil {
		return domain.TableInfo{}, conn.wrapQueryError(err)
	}
	// A view carries no indexes, and SHOW CREATE TABLE on it reports a
	// four-column shape (view definition plus charset pair), so the
	// definition order applies to base tables only.
	if info.Kind == domain.TableKindTable {
		// Definition order (SHOW CREATE's KEY clause order), not the
		// alphabetical read order: adds and renames keep their position.
		order, err := conn.indexDefinitionOrder(ctx, conn.db, schema, table)
		if err != nil {
			return domain.TableInfo{}, err
		}
		sortByDefinitionOrder(info.Indexes,
			func(meta domain.IndexMeta) string { return meta.Name }, order)
	}
	foreignKeys, err := conn.foreignKeyDefinitions(ctx, conn.db, schema, table)
	if err != nil {
		return domain.TableInfo{}, err
	}
	info.ForeignKeys = foreignKeys
	// The enforcement flags ride the checks' own read (SHOW CREATE
	// TABLE) — base tables only; a view holds no constraints or
	// triggers anyway.
	if info.Kind == domain.TableKindTable {
		checks, err := conn.checkDefinitions(ctx, conn.db, schema, table)
		if err != nil {
			return domain.TableInfo{}, err
		}
		info.Checks = checks
		definitions, err := conn.triggerDefinitions(ctx, conn.db, schema, table)
		if err != nil {
			return domain.TableInfo{}, err
		}
		// The wire's TriggerMeta carries no order — the slot stays the
		// plan path's internal field.
		triggers := make([]domain.TriggerMeta, 0, len(definitions))
		for _, definition := range definitions {
			triggers = append(triggers, domain.TriggerMeta{
				Name: definition.Name, Timing: definition.Timing,
				Event: definition.Event, Body: definition.Body,
			})
		}
		info.Triggers = triggers
	}
	return info, nil
}

// AllForeignKeys lists every foreign key of the instance (user schemas
// only, single round trip). Composite foreign keys yield one row per
// column.
func (conn *Conn) AllForeignKeys(ctx context.Context) ([]domain.FK, error) {
	rows, err := conn.db.QueryContext(ctx, `
		SELECT kcu.constraint_name,
		       kcu.table_schema, kcu.table_name, kcu.column_name,
		       kcu.referenced_table_schema, kcu.referenced_table_name, kcu.referenced_column_name
		FROM information_schema.key_column_usage kcu
		JOIN information_schema.referential_constraints rc
		  ON kcu.constraint_schema = rc.constraint_schema
		 AND kcu.constraint_name = rc.constraint_name
		WHERE kcu.referenced_table_name IS NOT NULL
		  AND kcu.table_schema NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')
		ORDER BY kcu.table_schema, kcu.table_name, kcu.constraint_name, kcu.ordinal_position`)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	return scanForeignKeys(rows)
}

// ForeignKeys lists the foreign key column edges of one table. Composite
// foreign keys yield one row per column.
func (conn *Conn) ForeignKeys(ctx context.Context, schema, table string) ([]domain.FK, error) {
	rows, err := conn.db.QueryContext(ctx, `
		SELECT kcu.constraint_name,
		       kcu.table_schema, kcu.table_name, kcu.column_name,
		       kcu.referenced_table_schema, kcu.referenced_table_name, kcu.referenced_column_name
		FROM information_schema.key_column_usage kcu
		JOIN information_schema.referential_constraints rc
		  ON kcu.constraint_schema = rc.constraint_schema
		 AND kcu.constraint_name = rc.constraint_name
		WHERE kcu.table_schema = ? AND kcu.table_name = ?
		  AND kcu.referenced_table_name IS NOT NULL
		ORDER BY kcu.constraint_name, kcu.ordinal_position`, schema, table)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	return scanForeignKeys(rows)
}

func scanForeignKeys(rows *sql.Rows) ([]domain.FK, error) {
	foreignKeys := make([]domain.FK, 0)
	for rows.Next() {
		var foreignKey domain.FK
		if err := rows.Scan(&foreignKey.Name,
			&foreignKey.Schema, &foreignKey.Table, &foreignKey.Column,
			&foreignKey.RefSchema, &foreignKey.RefTable, &foreignKey.RefColumn); err != nil {
			return nil, fmt.Errorf("mysql: scan foreign key: %w", err)
		}
		foreignKeys = append(foreignKeys, foreignKey)
	}
	return foreignKeys, rows.Err()
}
