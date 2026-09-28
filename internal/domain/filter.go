package domain

// Filter AST: dialect-neutral, pure data. Rendered to parameterized SQL
// by the filter package; values travel as query arguments, never as
// SQL text.

// FilterNode is implemented by all filter expression nodes.
type FilterNode interface{ isFilterNode() }

// LogicalOp combines the parts of a logical node.
type LogicalOp string

const (
	OpAnd LogicalOp = "and"
	OpOr  LogicalOp = "or"
)

// Logical combines sub-expressions with AND or OR.
type Logical struct {
	Op    LogicalOp    `json:"op"`
	Parts []FilterNode `json:"parts"`
}

// CompareOp compares a column with a value: a scalar for most operators,
// a list for in / not_in.
type CompareOp string

const (
	OpEq      CompareOp = "eq"
	OpNe      CompareOp = "ne"
	OpGt      CompareOp = "gt"
	OpGe      CompareOp = "ge"
	OpLt      CompareOp = "lt"
	OpLe      CompareOp = "le"
	OpLike    CompareOp = "like"
	OpNotLike CompareOp = "not_like"
	OpIn      CompareOp = "in"
	OpNotIn   CompareOp = "not_in"
)

// Compare is a column-to-value comparison.
type Compare struct {
	Column string    `json:"column"`
	Op     CompareOp `json:"op"`
	Value  any       `json:"value"`
}

// IsNull matches NULL (or non-NULL when negated).
type IsNull struct {
	Column string `json:"column"`
	Negate bool   `json:"negate"`
}

// Between matches a closed range.
type Between struct {
	Column string `json:"column"`
	Min    any    `json:"min"`
	Max    any    `json:"max"`
}

func (*Logical) isFilterNode() {}
func (*Compare) isFilterNode() {}
func (*IsNull) isFilterNode()  {}
func (*Between) isFilterNode() {}
