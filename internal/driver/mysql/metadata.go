package mysql

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"net"
	"sort"
	"strconv"
	"strings"

	"github.com/ykan821/kingfisher/internal/domain"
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
		order, err := indexDefinitionOrder(ctx, conn.db, schema, table)
		if err != nil {
			return domain.TableInfo{}, conn.wrapQueryError(err)
		}
		rank := func(name string) int {
			if position, ok := order[name]; ok {
				return position
			}
			return len(order)
		}
		sort.SliceStable(info.Indexes, func(i, j int) bool {
			return rank(info.Indexes[i].Name) < rank(info.Indexes[j].Name)
		})
	}
	foreignKeys, err := conn.tableForeignKeyConstraints(ctx, schema, table)
	if err != nil {
		return domain.TableInfo{}, err
	}
	info.ForeignKeys = foreignKeys
	// Checks read their enforcement off SHOW CREATE TABLE, whose view
	// shape differs (the four-column view definition) — base tables
	// only; a view holds no constraints or triggers anyway.
	if info.Kind == domain.TableKindTable {
		checks, err := conn.tableCheckConstraints(ctx, schema, table)
		if err != nil {
			return domain.TableInfo{}, err
		}
		info.Checks = checks
		triggers, err := conn.tableTriggers(ctx, schema, table)
		if err != nil {
			return domain.TableInfo{}, err
		}
		info.Triggers = triggers
	}
	return info, nil
}

// tableForeignKeyConstraints reads the table's foreign keys as
// constraint-level aggregates: one row per constraint, member columns
// in key order, actions in the server's own words. A read failure
// fails the whole TableInfo — an empty set must never read as "no
// foreign keys" downstream.
func (conn *Conn) tableForeignKeyConstraints(ctx context.Context, schema, table string) ([]domain.ForeignKeyMeta, error) {
	rows, err := conn.db.QueryContext(ctx, `
		SELECT kcu.constraint_name, kcu.column_name,
		       rc.referenced_table_name, kcu.referenced_column_name,
		       rc.update_rule, rc.delete_rule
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

	constraints := make([]domain.ForeignKeyMeta, 0, 2)
	for rows.Next() {
		var name, refTable, refColumn, onUpdate, onDelete string
		var column string
		if err := rows.Scan(&name, &column, &refTable, &refColumn, &onUpdate, &onDelete); err != nil {
			return nil, fmt.Errorf("mysql: scan foreign key constraint: %w", err)
		}
		if len(constraints) == 0 || constraints[len(constraints)-1].Name != name {
			constraints = append(constraints, domain.ForeignKeyMeta{
				Name:       name,
				Columns:    []string{column},
				RefTable:   refTable,
				RefColumns: []string{refColumn},
				OnUpdate:   onUpdate,
				OnDelete:   onDelete,
			})
			continue
		}
		constraint := &constraints[len(constraints)-1]
		constraint.Columns = append(constraint.Columns, column)
		constraint.RefColumns = append(constraint.RefColumns, refColumn)
	}
	if err := rows.Err(); err != nil {
		return nil, conn.wrapQueryError(err)
	}
	return constraints, nil
}

// tableCheckConstraints reads the table's check constraints: the bare
// condition (the catalog stores its own paren pair around it), and the
// enforced flag off SHOW CREATE TABLE — the clause table does not
// carry it. A read failure fails the whole TableInfo — an empty set
// must never read as "no checks" downstream.
func (conn *Conn) tableCheckConstraints(ctx context.Context, schema, table string) ([]domain.CheckMeta, error) {
	rows, err := conn.db.QueryContext(ctx, `
		SELECT tc.constraint_name, cc.check_clause
		FROM information_schema.table_constraints tc
		JOIN information_schema.check_constraints cc
		  ON cc.constraint_schema = tc.constraint_schema
		 AND cc.constraint_name = tc.constraint_name
		WHERE tc.table_schema = ? AND tc.table_name = ?
		  AND tc.constraint_type = 'CHECK'
		ORDER BY tc.constraint_name`, schema, table)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	checks := make([]domain.CheckMeta, 0, 2)
	for rows.Next() {
		var name, clause string
		if err := rows.Scan(&name, &clause); err != nil {
			return nil, fmt.Errorf("mysql: scan check constraint: %w", err)
		}
		checks = append(checks, domain.CheckMeta{
			Name:       name,
			Expression: bareClause(clause),
		})
	}
	if err := rows.Err(); err != nil {
		return nil, conn.wrapQueryError(err)
	}
	var createName, ddl string
	if err := conn.db.QueryRowContext(ctx,
		"SHOW CREATE TABLE "+quoteIdent(schema)+"."+quoteIdent(table)).Scan(&createName, &ddl); err != nil {
		return nil, conn.wrapQueryError(err)
	}
	enforcement := checkEnforcementFromDDL(ddl)
	for index := range checks {
		checks[index].Enforced = enforcement[checks[index].Name]
	}
	return checks, nil
}

// tableTriggers reads the table's triggers: the timing and event words
// in the server's own spelling and the body verbatim. A read failure
// fails the whole TableInfo — an empty set must never read as "no
// triggers" downstream.
func (conn *Conn) tableTriggers(ctx context.Context, schema, table string) ([]domain.TriggerMeta, error) {
	rows, err := conn.db.QueryContext(ctx, `
		SELECT trigger_name, action_timing, event_manipulation, action_statement
		FROM information_schema.triggers
		WHERE trigger_schema = ? AND event_object_table = ?
		ORDER BY trigger_name`, schema, table)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	triggers := make([]domain.TriggerMeta, 0, 2)
	for rows.Next() {
		var trigger domain.TriggerMeta
		if err := rows.Scan(&trigger.Name, &trigger.Timing, &trigger.Event, &trigger.Body); err != nil {
			return nil, fmt.Errorf("mysql: scan trigger: %w", err)
		}
		triggers = append(triggers, trigger)
	}
	return triggers, rows.Err()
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
