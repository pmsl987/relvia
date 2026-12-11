package domain

import "encoding/json"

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
// comparison over NULL is always NULL and would silently drop rows. A
// cursor excludes include_total: the total belongs to the count-first
// window modes, not to keyset scrolling.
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
