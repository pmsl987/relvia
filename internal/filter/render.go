// Package filter renders domain filter expressions into dialect-specific,
// parameterized SQL fragments. Values are always passed as query
// arguments, never interpolated into the SQL text.
package filter

import (
	"errors"
	"fmt"
	"strings"

	"github.com/ykan821/kingfisher/internal/domain"
)

// RenderMySQL renders a filter tree as a MySQL WHERE clause body
// (without the WHERE keyword). A nil node renders as empty SQL.
func RenderMySQL(node domain.FilterNode) (string, []any, error) {
	if node == nil {
		return "", nil, nil
	}
	return renderNode(node)
}

// renderNode dispatches on the node type; each renderer returns its own
// SQL fragment and query arguments, callers concatenate.
func renderNode(node domain.FilterNode) (string, []any, error) {
	// A typed nil pointer inside the interface would panic in the
	// renderers; reject it here.
	switch n := node.(type) {
	case *domain.Logical:
		if n == nil {
			return "", nil, errors.New("filter: nil logical node")
		}
		return renderLogical(n)
	case *domain.Compare:
		if n == nil {
			return "", nil, errors.New("filter: nil compare node")
		}
		return renderCompare(n)
	case *domain.IsNull:
		if n == nil {
			return "", nil, errors.New("filter: nil is-null node")
		}
		return renderIsNull(n)
	case *domain.Between:
		if n == nil {
			return "", nil, errors.New("filter: nil between node")
		}
		return renderBetween(n)
	default:
		return "", nil, fmt.Errorf("filter: unknown node type %T", node)
	}
}

// requireColumn rejects empty column names early: they would otherwise
// surface as cryptic SQL syntax errors from the database.
func requireColumn(name string) error {
	if name == "" {
		return errors.New("filter: empty column")
	}
	return nil
}

func renderLogical(node *domain.Logical) (string, []any, error) {
	if len(node.Parts) == 0 {
		return "", nil, errors.New("filter: logical node has no parts")
	}
	if node.Op != domain.OpAnd && node.Op != domain.OpOr {
		return "", nil, fmt.Errorf("filter: unknown logical op %q", node.Op)
	}

	fragments := make([]string, 0, len(node.Parts))
	var args []any
	for _, part := range node.Parts {
		fragment, partArgs, err := renderNode(part)
		if err != nil {
			return "", nil, err
		}
		fragments = append(fragments, "("+fragment+")")
		args = append(args, partArgs...)
	}
	separator := " " + strings.ToUpper(string(node.Op)) + " "
	return strings.Join(fragments, separator), args, nil
}

func renderCompare(node *domain.Compare) (string, []any, error) {
	if err := requireColumn(node.Column); err != nil {
		return "", nil, err
	}
	if node.Op == domain.OpIn || node.Op == domain.OpNotIn {
		return renderIn(node)
	}
	if node.Value == nil {
		return "", nil, fmt.Errorf("filter: op %q with nil value; use is_null instead", node.Op)
	}
	operator, ok := compareSQL[node.Op]
	if !ok {
		return "", nil, fmt.Errorf("filter: unknown compare op %q", node.Op)
	}
	return quoteIdent(node.Column) + " " + operator + " ?", []any{node.Value}, nil
}

func renderIn(node *domain.Compare) (string, []any, error) {
	values, ok := node.Value.([]any)
	if !ok || len(values) == 0 {
		return "", nil, fmt.Errorf("filter: op %q requires a non-empty list value", node.Op)
	}

	args := make([]any, len(values))
	placeholders := make([]string, len(values))
	for i, value := range values {
		// NULL in an IN list never matches, silently dropping rows.
		if value == nil {
			return "", nil, fmt.Errorf("filter: op %q list contains nil", node.Op)
		}
		args[i] = value
		placeholders[i] = "?"
	}

	not := ""
	if node.Op == domain.OpNotIn {
		not = " NOT"
	}
	sql := quoteIdent(node.Column) + not + " IN (" + strings.Join(placeholders, ",") + ")"
	return sql, args, nil
}

func renderIsNull(node *domain.IsNull) (string, []any, error) {
	if err := requireColumn(node.Column); err != nil {
		return "", nil, err
	}
	if node.Negate {
		return quoteIdent(node.Column) + " IS NOT NULL", nil, nil
	}
	return quoteIdent(node.Column) + " IS NULL", nil, nil
}

func renderBetween(node *domain.Between) (string, []any, error) {
	if err := requireColumn(node.Column); err != nil {
		return "", nil, err
	}
	if node.Min == nil || node.Max == nil {
		return "", nil, errors.New("filter: between with nil bound")
	}
	return quoteIdent(node.Column) + " BETWEEN ? AND ?", []any{node.Min, node.Max}, nil
}

var compareSQL = map[domain.CompareOp]string{
	domain.OpEq:      "=",
	domain.OpNe:      "<>",
	domain.OpGt:      ">",
	domain.OpGe:      ">=",
	domain.OpLt:      "<",
	domain.OpLe:      "<=",
	domain.OpLike:    "LIKE",
	domain.OpNotLike: "NOT LIKE",
}

// quoteIdent quotes a MySQL identifier. Identifiers cannot be
// parameterized, so embedded backticks are doubled to defuse them.
func quoteIdent(name string) string {
	return "`" + strings.ReplaceAll(name, "`", "``") + "`"
}
