package domain

// TableKind distinguishes base tables from views.
type TableKind string

const (
	TableKindTable TableKind = "table"
	TableKindView  TableKind = "view"
)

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

// TableName is one entry of an instance-wide table-name listing: the
// schema it lives in, its name, and its kind. It carries no statistics
// — the listing path stays free of the columns that make old MySQL
// servers open every table against the engine.
type TableName struct {
	Schema string    `json:"schema"`
	Name   string    `json:"name"`
	Kind   TableKind `json:"kind"`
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
