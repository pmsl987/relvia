// Package domain holds the core shared types used across layers.
// It must stay dependency-free: no imports from sibling packages.
package domain

import "encoding/json"

// Version is the application version, managed at release time.
const Version = "0.0.0-dev"

// Pong is the response payload of system.Ping.
type Pong struct {
	Version string `json:"version"`
}

// MemoryStats is the process memory usage reported by system.Memory.
type MemoryStats struct {
	// RssBytes is the OS view of the resident set (0 when the platform
	// reader is unimplemented).
	RssBytes  uint64 `json:"rss_bytes"`
	HeapBytes uint64 `json:"heap_bytes"`
}

// CellChange carries one column's new value. Value is any JSON scalar
// or null; the driver binds it as a query parameter — SQL text is never
// assembled on the client.
type CellChange struct {
	Column string `json:"column"`
	Value  any    `json:"value"`
}

// RowUpdate locates one row by its key tuple and the cells to set.
type RowUpdate struct {
	KeyValues []any        `json:"key_values"`
	Sets      []CellChange `json:"sets"`
}

// RowDelete locates one row by its key tuple.
type RowDelete struct {
	KeyValues []any `json:"key_values"`
}

// RowInsert carries one new row's cells; inserts ignore the change
// set's key columns (auto-increment keys are assigned server-side).
type RowInsert struct {
	Values []CellChange `json:"values"`
}

// ChangeSet is the pending edit buffer's wire form: every located row
// keyed by the same columns (v1: the single-column primary key —
// composite-key tables are not editable yet).
type ChangeSet struct {
	Schema     string   `json:"schema"`
	Table      string   `json:"table"`
	KeyColumns []string `json:"key_columns"`
	// BatchID is the client-generated idempotency key: a committed
	// batch replays its stored result instead of executing again (the
	// commit-then-timeout window would otherwise double-apply INSERTs,
	// which carry no natural dedup key the way UPDATE/DELETE do).
	BatchID string      `json:"batch_id,omitempty"`
	Updates []RowUpdate `json:"updates,omitempty"`
	Deletes []RowDelete `json:"deletes,omitempty"`
	Inserts []RowInsert `json:"inserts,omitempty"`
}

// ApplyResult reports a committed change set.
type ApplyResult struct {
	UpdatedRows  int `json:"updated_rows"`
	DeletedRows  int `json:"deleted_rows"`
	InsertedRows int `json:"inserted_rows"`
	// InsertedKeys carries one entry per insert — the server-assigned
	// key where the driver can read it (MySQL auto-increment;
	// JSON-number typed). Zero means the driver could not read a key
	// (a natural-key insert); the client refreshes by query instead.
	InsertedKeys []any `json:"inserted_keys,omitempty"`
}

// ExportResult reports one completed file export.
type ExportResult struct {
	RowsWritten int64 `json:"rows_written"`
	// Path echoes the file actually written: a taken target gets a
	// sequence suffix instead of an overwrite, so the client's done
	// readout must show this, not the requested path.
	Path string `json:"path"`
	// Download carries the one-shot attachment URL of a server-side
	// temp export (the browser channel, empty request path).
	Download string `json:"download,omitempty"`
}

// ExportProgress reports how far one in-flight export has written.
type ExportProgress struct {
	RowsWritten int64 `json:"rows_written"`
	Running     bool  `json:"running"`
}

// ExportOptions tunes the encoding of one export (spec-api §8); zero
// values select the defaults of the quick path. NullLiteral is an enum
// ("\N", "NULL", "EMPTY") because the wire cannot carry an empty
// string as a choice.
type ExportOptions struct {
	Delimiter    string `json:"delimiter,omitempty"`
	NullLiteral  string `json:"null_literal,omitempty"`
	FormulaGuard *bool  `json:"formula_guard,omitempty"`
	Bom          *bool  `json:"bom,omitempty"`
	Header       *bool  `json:"header,omitempty"`
	// Indent switches json from one compact record per line to an
	// indented layout.
	Indent bool `json:"indent,omitempty"`
	// CellType picks the xlsx cell typing (spec-api §8): numeric (the
	// default) writes plain integers and float/double as number cells;
	// text writes every value as literal text.
	CellType string `json:"cell_type,omitempty"`
	// InsertVerb picks the sql INSERT semantics (spec-api §8): insert
	// (the default) fails on a duplicate key, insert_ignore skips the
	// conflicting row, replace deletes the old row first.
	InsertVerb string `json:"insert_verb,omitempty"`
	// BatchRows is the sql statement batch: rows per INSERT statement,
	// 0 = the writer default.
	BatchRows int `json:"batch_rows,omitempty"`
	// Ddl opens the sql file with the table's CREATE statement.
	Ddl bool `json:"ddl,omitempty"`
	// Overwrite is the write-target clause, not an encoding: true only
	// when the caller already confirmed an overwrite (the native save
	// dialog's replace prompt). Any other caller omits it, and a taken
	// target is numbered — never overwritten.
	Overwrite bool `json:"overwrite,omitempty"`
}

// TableKind distinguishes base tables from views.
type TableKind string

const (
	TableKindTable TableKind = "table"
	TableKindView  TableKind = "view"
)

// ConnConfig describes a saved database connection. The password is
// assembled at dial time from the secret store and is never persisted
// by the store layer.
type ConnConfig struct {
	ID       string            `json:"id"`
	Name     string            `json:"name"`
	Driver   string            `json:"driver"`
	Host     string            `json:"host"`
	Port     int               `json:"port"`
	User     string            `json:"user"`
	Password string            `json:"password,omitempty"`
	Database string            `json:"database"`
	Params   map[string]string `json:"params,omitempty"`
	// ReadOnly pins the session to server-enforced read-only (the
	// user's choice, e.g. a production connection). Defaults to false:
	// the editor's safety lives in the buffer/apply contract, not in a
	// global write lock.
	ReadOnly bool `json:"readonly,omitempty"`
}

// Schema is a database (schema) entry.
type Schema struct {
	Name string `json:"name"`
}

// TableMeta describes a table or view.
type TableMeta struct {
	Schema  string    `json:"schema"`
	Name    string    `json:"name"`
	Kind    TableKind `json:"kind"`
	RowsEst int64     `json:"rows_est"`
}

// ColumnMeta describes a table column.
type ColumnMeta struct {
	Name      string `json:"name"`
	Type      string `json:"type"`
	Nullable  bool   `json:"nullable"`
	IsPrimary bool   `json:"is_primary"`
	Comment   string `json:"comment"`
	// Default is the column's declared DEFAULT value or expression
	// verbatim ("5", "user", "CURRENT_TIMESTAMP"); nil = none. A
	// nullable column then falls back to NULL, a NOT NULL one becomes
	// insert-required. Older servers (5.7) report an explicit DEFAULT
	// NULL as the literal string "NULL" — either spelling means the
	// same clause to callers.
	Default *string `json:"default,omitempty"`
	// InsertRequired marks a column an INSERT may not omit — NOT NULL,
	// no default, and none of the server's implicit escapes. The
	// insert block flags these before the server rejects the apply.
	InsertRequired bool `json:"insert_required,omitempty"`
	// ColumnKey is the server's own column-level index projection:
	// "PRI" (primary-key member), "UNI" (leading column of a unique
	// index), "MUL" (leading column of a non-unique index), "" (none).
	// Composite members beyond the leading column carry "" — the
	// server reports no mark for suffix columns.
	ColumnKey string `json:"column_key,omitempty"`
	// Extra is the server's extra column verbatim ("auto_increment",
	// "DEFAULT_GENERATED", "on update CURRENT_TIMESTAMP", "VIRTUAL
	// GENERATED", ...). The structure editor locks generated columns
	// read-only off this marker.
	Extra string `json:"extra,omitempty"`
	// Charset/Collation are the column's character set in the wire's
	// empty-when-absent shape (binary kinds, non-strings); a collation
	// always goes with its charset.
	Charset   string `json:"charset,omitempty"`
	Collation string `json:"collation,omitempty"`
}

// IndexPartMeta is one key part of an index as the server reports it:
// a column reference (Column non-empty, optional prefix length and
// direction) or a functional expression (Expression verbatim).
type IndexPartMeta struct {
	Column string `json:"column,omitempty"`
	// Prefix is the key-part length: 0 = the whole column.
	Prefix     int    `json:"prefix,omitempty"`
	Desc       bool   `json:"desc,omitempty"`
	Expression string `json:"expression,omitempty"`
}

// IndexMeta describes one index of a table: its columns in key order.
type IndexMeta struct {
	Name    string   `json:"name"`
	Columns []string `json:"columns"`
	Unique  bool     `json:"unique"`
	Kind    string   `json:"kind"`
	// Cardinality is the distinct-value estimate of the leading column;
	// nil when the server reports none (e.g. views, unfresh stats).
	Cardinality *int64 `json:"cardinality,omitempty"`
	// Parts spells each key part in key order; for a plain-column
	// index Parts[i] corresponds to Columns[i]. Invisible/Comment are
	// additive display fields (8.0+).
	Parts     []IndexPartMeta `json:"parts,omitempty"`
	Invisible bool            `json:"invisible,omitempty"`
	Comment   string          `json:"comment,omitempty"`
}

// Property is one named table statistic as the server reports it:
// display name (the server's own wording, untranslated) and raw
// value. Empty values are dropped at the source, not hidden
// per-field downstream.
type Property struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// TableInfo describes one table or view as ordered property pairs plus
// grouped indexes. Views report sparse properties and no indexes.
type TableInfo struct {
	Schema      string           `json:"schema"`
	Name        string           `json:"name"`
	Kind        TableKind        `json:"kind"`
	Properties  []Property       `json:"properties"`
	Indexes     []IndexMeta      `json:"indexes"`
	ForeignKeys []ForeignKeyMeta `json:"foreign_key_constraints,omitempty"`
	Checks      []CheckMeta      `json:"check_constraints,omitempty"`
	Triggers    []TriggerMeta    `json:"triggers,omitempty"`
}

// ForeignKeyMeta is one foreign key constraint of a table, the
// constraint-level aggregate (the edge-level read is FK): the member
// columns in key order, the referenced table and columns, and the two
// actions in the server's own words (NO ACTION / RESTRICT / CASCADE /
// SET NULL).
type ForeignKeyMeta struct {
	Name       string   `json:"name"`
	Columns    []string `json:"columns"`
	RefTable   string   `json:"ref_table"`
	RefColumns []string `json:"ref_columns"`
	OnUpdate   string   `json:"on_update"`
	OnDelete   string   `json:"on_delete"`
}

// CheckMeta is one check constraint of a table: the bare condition
// (the stored clause, the server's own spelling) and its enforced
// state.
type CheckMeta struct {
	Name       string `json:"name"`
	Expression string `json:"expression"`
	Enforced   bool   `json:"enforced"`
}

// TriggerMeta is one trigger of a table: the timing and event words in
// the server's own spelling and the body verbatim.
type TriggerMeta struct {
	Name   string `json:"name"`
	Timing string `json:"timing"`
	Event  string `json:"event"`
	Body   string `json:"body"`
}

// FK describes a foreign key: Column in (Schema, Table) references RefColumn.
type FK struct {
	Name      string `json:"name"`
	Schema    string `json:"schema"`
	Table     string `json:"table"`
	Column    string `json:"column"`
	RefSchema string `json:"ref_schema"`
	RefTable  string `json:"ref_table"`
	RefColumn string `json:"ref_column"`
}

// ConnectionRef names a saved connection by ID.
type ConnectionRef struct {
	ID string `json:"id"`
}

// SchemaRequest asks for the schemas of one connection.
type SchemaRequest struct {
	ConnectionID string `json:"connection_id"`
}

// TableRequest asks for the tables of one schema.
type TableRequest struct {
	ConnectionID string `json:"connection_id"`
	Schema       string `json:"schema"`
}

// ColumnRequest asks for columns, foreign keys, or the full table info
// of one table.
type ColumnRequest struct {
	ConnectionID string `json:"connection_id"`
	Schema       string `json:"schema"`
	Table        string `json:"table"`
}

// ConnectionTestResult reports a connectivity probe.
type ConnectionTestResult struct {
	OK        bool  `json:"ok"`
	LatencyMs int64 `json:"latency_ms"`
}

// RelationType is the cardinality of a manual relation.
type RelationType string

const (
	RelationTypeOneToMany  RelationType = "1:N"
	RelationTypeOneToOne   RelationType = "1:1"
	RelationTypeManyToMany RelationType = "N:N"
)

// Relation is a manually defined column-level edge between two
// endpoints; each endpoint carries its own connection, so relations can
// cross schemas and instances. The edge is undirected: from/to is pure
// storage order, and each endpoint's cardinality is explicit (from_card
// / to_card) — type is derived for display only. The coordinate system
// uses structural identifiers only — physical addresses never appear
// here (D15).
type Relation struct {
	ID               string       `json:"id"`
	FromConnectionID string       `json:"from_connection_id"`
	FromSchema       string       `json:"from_schema"`
	FromTable        string       `json:"from_table"`
	FromColumn       string       `json:"from_column"`
	FromCard         string       `json:"from_card"`
	ToConnectionID   string       `json:"to_connection_id"`
	ToSchema         string       `json:"to_schema"`
	ToTable          string       `json:"to_table"`
	ToColumn         string       `json:"to_column"`
	ToCard           string       `json:"to_card"`
	Type             RelationType `json:"type"`
	Name             string       `json:"name"`
	Note             string       `json:"note"`
}

// DeriveType computes the display cardinality from the endpoint cards.
func DeriveType(fromCard, toCard string) RelationType {
	if fromCard == toCard {
		if fromCard == "1" {
			return RelationTypeOneToOne
		}
		return RelationTypeManyToMany
	}
	return RelationTypeOneToMany
}

// RelationListRequest asks for all relations (the canvas is global).
type RelationListRequest struct{}

// RelationLookupRequest asks for the unified edge set (manual relations
// ∪ declared foreign keys, canvas-global).
type RelationLookupRequest struct{}

// LookupEdge is one edge of the unified set: a manual relation or a
// declared foreign key. FK edges carry the owning connection on both
// endpoints; a manual relation overrides an FK on the same column pair
// (user intent wins), the service deduplicates before returning.
type LookupEdge struct {
	Source string `json:"source"` // "manual" | "fk"

	// Manual-relation fields (empty on FK edges).
	ID       string       `json:"id,omitempty"`
	Type     RelationType `json:"type,omitempty"`
	Name     string       `json:"name,omitempty"`
	FromCard string       `json:"from_card,omitempty"`
	ToCard   string       `json:"to_card,omitempty"`

	// Endpoints (both kinds); FK edges are implicitly N (from) : 1 (to).
	FromConnectionID string `json:"from_connection_id"`
	FromSchema       string `json:"from_schema"`
	FromTable        string `json:"from_table"`
	FromColumn       string `json:"from_column"`
	ToConnectionID   string `json:"to_connection_id"`
	ToSchema         string `json:"to_schema"`
	ToTable          string `json:"to_table"`
	ToColumn         string `json:"to_column"`
}

// RelationDeleteRequest names a relation by ID.
type RelationDeleteRequest struct {
	ID string `json:"id"`
}

// RelationLayoutRequest reads or writes the global ER canvas layout.
// With Positions → save; without → read.
type RelationLayoutRequest struct {
	Positions string `json:"positions,omitempty"`
}

// RelationLayoutResponse carries the ER canvas positions JSON.
type RelationLayoutResponse struct {
	Positions string `json:"positions"`
}

// SortDir is a sort direction.
type SortDir string

const (
	SortAsc  SortDir = "asc"
	SortDesc SortDir = "desc"
)

// OrderTerm is one ORDER BY term.
type OrderTerm struct {
	Column string  `json:"column"`
	Dir    SortDir `json:"dir"`
}

// PageModeLast asks the driver to resolve the last page itself: it
// counts the match set first, then fetches ceil(total/limit) offset.
const PageModeLast = "last"

// Page is an offset pagination window. Mode "last" turns the fetch
// into a count-then-seek (spec-api §3); empty means a plain window.
type Page struct {
	Offset int    `json:"offset"`
	Limit  int    `json:"limit"`
	Mode   string `json:"mode,omitempty"`
}

// MaxPageLimit is the hard upper bound for one response page (spec-api).
const MaxPageLimit = 1000

// Cursor is a keyset position for continued scrolling: the columns must
// match the ORDER BY prefix and values are the last delivered row's
// cells in that order. NULL values are rejected — a row constructor
// comparison over NULL is always NULL and would silently drop rows.
type Cursor struct {
	Columns []string `json:"columns"`
	Values  []any    `json:"values"`
}

// QuerySpec is a structured, dialect-neutral query: the filter travels as
// an AST; rendering and parameterization happen inside the driver.
type QuerySpec struct {
	ConnID  string   `json:"conn_id"`
	Schema  string   `json:"schema"`
	Table   string   `json:"table"`
	Columns []string `json:"columns,omitempty"`
	// Where is raw WHERE text, spliced verbatim into the SELECT
	// template (Navicat model). Channel-level controls apply: the table
	// identifier is quoted server-side, LIMIT/OFFSET are clamped, and
	// stacked statements are rejected by the driver (multiStatements
	// off). Takes precedence over Filter.
	Where        string      `json:"where,omitempty"`
	Filter       FilterNode  `json:"filter,omitempty"`
	Order        []OrderTerm `json:"order,omitempty"`
	Cursor       *Cursor     `json:"cursor,omitempty"`
	Page         Page        `json:"page"`
	QueryID      string      `json:"query_id,omitempty"`
	IncludeTotal bool        `json:"include_total,omitempty"`
}

// UnmarshalJSON decodes the filter through its kind discriminator; the
// interface field itself has no default decoding.
func (spec *QuerySpec) UnmarshalJSON(data []byte) error {
	var wire struct {
		ConnID       string          `json:"conn_id"`
		Schema       string          `json:"schema"`
		Table        string          `json:"table"`
		Columns      []string        `json:"columns"`
		Where        string          `json:"where"`
		Filter       json.RawMessage `json:"filter"`
		Order        []OrderTerm     `json:"order"`
		Cursor       *Cursor         `json:"cursor"`
		Page         Page            `json:"page"`
		QueryID      string          `json:"query_id"`
		IncludeTotal bool            `json:"include_total"`
	}
	if err := json.Unmarshal(data, &wire); err != nil {
		return err
	}
	spec.ConnID = wire.ConnID
	spec.Schema = wire.Schema
	spec.Table = wire.Table
	spec.Columns = wire.Columns
	spec.Where = wire.Where
	spec.Order = wire.Order
	spec.Cursor = wire.Cursor
	spec.Page = wire.Page
	spec.QueryID = wire.QueryID
	spec.IncludeTotal = wire.IncludeTotal
	if len(wire.Filter) > 0 && string(wire.Filter) != "null" {
		node, err := ParseFilterNode(wire.Filter)
		if err != nil {
			return err
		}
		spec.Filter = node
	}
	return nil
}

// ResultColumn is the metadata of one result column.
type ResultColumn struct {
	Name     string `json:"name"`
	Type     string `json:"type"`
	Nullable bool   `json:"nullable"`
}

// Result is a bounded page of rows in compact columnar form.
type Result struct {
	Columns   []ResultColumn `json:"columns"`
	Rows      [][]any        `json:"rows"`
	Total     *int64         `json:"total,omitempty"`
	Page      Page           `json:"page"`
	ElapsedMs int64          `json:"elapsed_ms"`
	// Truncated marks a free-SQL result that stopped at the row cap —
	// the statement itself carried no LIMIT, the reader stopped early.
	Truncated bool `json:"truncated,omitempty"`
	// Sql is the exact statement the driver executed (the assembler is
	// server-side; the client only ever sees fragments). Placeholders
	// appear as "?" when the structured-filter path carried values.
	Sql string `json:"sql,omitempty"`
}
