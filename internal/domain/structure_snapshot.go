package domain

// StructureSnapshot is the table state one client load saw — the base
// every plan and apply diffs against. The client holds it verbatim and
// sends it back with each draft, so statements render against the table
// the user saw, never against a fresh read: a change another session
// made in between is not in the snapshot, so it can neither be dropped
// by the whole-grid semantics nor be silently merged into a plan. A
// change that truly collides surfaces where the server raises it — at
// apply, as the statement's own error.
type StructureSnapshot struct {
	Schema      string                     `json:"schema"`
	Table       string                     `json:"table"`
	Options     StructureSnapshotOptions   `json:"options"`
	PrimaryKey  []string                   `json:"primary_key"`
	Columns     []StructureSnapshotColumn  `json:"columns"`
	Indexes     []StructureSnapshotIndex   `json:"indexes"`
	ForeignKeys []ForeignKeyMeta           `json:"foreign_keys"`
	Checks      []CheckMeta                `json:"checks"`
	Triggers    []StructureSnapshotTrigger `json:"triggers"`
}

// StructureSnapshotOptions is the table's option state. The
// auto-increment counter is deliberately absent: it moves with every
// insert, so carrying it would make ordinary writes look like change;
// a staged counter renders from the draft alone.
type StructureSnapshotOptions struct {
	Engine    string `json:"engine"`
	Charset   string `json:"charset"`
	Collation string `json:"collation"`
	RowFormat string `json:"row_format"`
	Comment   string `json:"comment"`
}

// StructureSnapshotColumn is one column whole: every attribute a
// full-definition re-render must re-name to survive. Default is
// three-state (nil = none); charset and collation carry "" for the
// catalog's NULL.
type StructureSnapshotColumn struct {
	Name                 string  `json:"name"`
	Type                 string  `json:"type"`
	Nullable             bool    `json:"nullable"`
	Comment              string  `json:"comment"`
	Default              *string `json:"default,omitempty"`
	Extra                string  `json:"extra"`
	Charset              string  `json:"charset,omitempty"`
	Collation            string  `json:"collation,omitempty"`
	GenerationExpression string  `json:"generation_expression,omitempty"`
	Srid                 int     `json:"srid,omitempty"` // 0 = none
}

// StructureSnapshotIndexPart is one key part: either a column (with an
// optional prefix length and direction) or a verbatim functional
// expression — the two spellings are mutually exclusive.
type StructureSnapshotIndexPart struct {
	Column     string `json:"column,omitempty"` // "" for a functional part
	Prefix     *int   `json:"prefix,omitempty"` // nil = whole column
	Desc       bool   `json:"desc,omitempty"`
	Expression string `json:"expression,omitempty"` // "" for a column part
}

// StructureSnapshotIndex is one index whole: the kind and visibility in
// the server's own spelling, parts in key order.
type StructureSnapshotIndex struct {
	Name      string                       `json:"name"`
	Primary   bool                         `json:"primary"`
	Unique    bool                         `json:"unique"`
	Kind      string                       `json:"kind"`
	Parts     []StructureSnapshotIndexPart `json:"parts"`
	Invisible bool                         `json:"invisible"`
	Comment   string                       `json:"comment"`
}

// StructureSnapshotTrigger is the display TriggerMeta plus the slot the
// trigger holds in its execution-order group (ACTION_ORDER) — the one
// planning input the display meta does not carry. A recreated trigger
// restores its slot; the slot never reaches a display.
type StructureSnapshotTrigger struct {
	Name   string `json:"name"`
	Timing string `json:"timing"`
	Event  string `json:"event"`
	Body   string `json:"body"`
	Order  int64  `json:"order"`
}
