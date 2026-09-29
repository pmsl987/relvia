// Package domain holds the core vocabulary types shared across layers.
// It must stay dependency-free: no imports from sibling packages.
package domain

import "encoding/json"

// Version is the application version, managed at release time.
const Version = "0.0.0-dev"

// Pong is the response payload of system.Ping.
type Pong struct {
	Version string `json:"version"`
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

// ColumnRequest asks for columns or foreign keys of one table.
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

// Page is an offset pagination window.
type Page struct {
	Offset int `json:"offset"`
	Limit  int `json:"limit"`
}

// MaxPageLimit is the hard upper bound for one response page (spec-api).
const MaxPageLimit = 1000

// QuerySpec is a structured, dialect-neutral query: the filter travels as
// an AST; rendering and parameterization happen inside the driver.
type QuerySpec struct {
	ConnID       string      `json:"conn_id"`
	Schema       string      `json:"schema"`
	Table        string      `json:"table"`
	Columns      []string    `json:"columns,omitempty"`
	Filter       FilterNode  `json:"filter,omitempty"`
	Order        []OrderTerm `json:"order,omitempty"`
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
		Filter       json.RawMessage `json:"filter"`
		Order        []OrderTerm     `json:"order"`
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
	spec.Order = wire.Order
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
}
