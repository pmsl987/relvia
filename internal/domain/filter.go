package domain

import (
	"encoding/json"
	"fmt"
)

// Filter AST: dialect-neutral, pure data. Rendered to parameterized SQL
// by the filter package; values travel as query arguments, never as
// SQL text.
//
// Wire form: every node carries a "kind" discriminator so the interface
// can be decoded from JSON (see ParseFilterNode).

// FilterNode is implemented by all filter expression nodes.
type FilterNode interface{ isFilterNode() }

// Node kinds for the wire discriminator.
const (
	NodeKindLogical = "logical"
	NodeKindCompare = "compare"
	NodeKindIsNull  = "is_null"
	NodeKindBetween = "between"
)

// ParseFilterNode decodes one wire-form node: {"kind": "...", ...}.
func ParseFilterNode(data []byte) (FilterNode, error) {
	var kindOnly struct {
		Kind string `json:"kind"`
	}
	if err := json.Unmarshal(data, &kindOnly); err != nil {
		return nil, fmt.Errorf("domain: filter node kind: %w", err)
	}
	switch kindOnly.Kind {
	case NodeKindLogical:
		var node Logical
		return &node, decodeNode(data, &node)
	case NodeKindCompare:
		var node Compare
		return &node, decodeNode(data, &node)
	case NodeKindIsNull:
		var node IsNull
		return &node, decodeNode(data, &node)
	case NodeKindBetween:
		var node Between
		return &node, decodeNode(data, &node)
	default:
		return nil, fmt.Errorf("domain: unknown filter node kind %q", kindOnly.Kind)
	}
}

func decodeNode(data []byte, node any) error {
	if err := json.Unmarshal(data, node); err != nil {
		return fmt.Errorf("domain: decode filter node: %w", err)
	}
	return nil
}

// UnmarshalJSON decodes nested parts, which are FilterNode interfaces.
func (node *Logical) UnmarshalJSON(data []byte) error {
	var proxy struct {
		Op    LogicalOp         `json:"op"`
		Parts []json.RawMessage `json:"parts"`
	}
	if err := json.Unmarshal(data, &proxy); err != nil {
		return fmt.Errorf("domain: decode logical node: %w", err)
	}
	node.Op = proxy.Op
	node.Parts = make([]FilterNode, 0, len(proxy.Parts))
	for _, raw := range proxy.Parts {
		part, err := ParseFilterNode(raw)
		if err != nil {
			return err
		}
		node.Parts = append(node.Parts, part)
	}
	return nil
}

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
