package mysql

import (
	"reflect"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

func TestRenderNil(t *testing.T) {
	sql, args, err := renderFilter(nil)
	if err != nil || sql != "" || args != nil {
		t.Fatalf("nil node: got (%q, %v, %v)", sql, args, err)
	}
}

func TestRenderCompare(t *testing.T) {
	cases := []struct {
		node domain.FilterNode
		sql  string
		args []any
	}{
		{&domain.Compare{Column: "user_id", Op: domain.OpEq, Value: 42}, "`user_id` = ?", []any{42}},
		{&domain.Compare{Column: "price", Op: domain.OpGe, Value: 9.9}, "`price` >= ?", []any{9.9}},
		{&domain.Compare{Column: "name", Op: domain.OpLike, Value: "%foo%"}, "`name` LIKE ?", []any{"%foo%"}},
		{&domain.Compare{Column: "status", Op: domain.OpIn, Value: []any{"a", "b"}}, "`status` IN (?,?)", []any{"a", "b"}},
		{&domain.Compare{Column: "status", Op: domain.OpNotIn, Value: []any{1}}, "`status` NOT IN (?)", []any{1}},
		{&domain.IsNull{Column: "deleted_at"}, "`deleted_at` IS NULL", nil},
		{&domain.IsNull{Column: "deleted_at", Negate: true}, "`deleted_at` IS NOT NULL", nil},
		{&domain.Between{Column: "age", Min: 18, Max: 65}, "`age` BETWEEN ? AND ?", []any{18, 65}},
	}
	for _, c := range cases {
		sql, args, err := renderFilter(c.node)
		if err != nil {
			t.Fatalf("%+v: unexpected error %v", c.node, err)
		}
		if sql != c.sql || !reflect.DeepEqual(args, c.args) {
			t.Fatalf("%+v: got (%q, %v), want (%q, %v)", c.node, sql, args, c.sql, c.args)
		}
	}
}

func TestRenderLogical(t *testing.T) {
	n := &domain.Logical{Op: domain.OpAnd, Parts: []domain.FilterNode{
		&domain.Compare{Column: "a", Op: domain.OpEq, Value: 1},
		&domain.Logical{Op: domain.OpOr, Parts: []domain.FilterNode{
			&domain.Compare{Column: "b", Op: domain.OpLt, Value: 5},
			&domain.IsNull{Column: "c"},
		}},
	}}
	sql, args, err := renderFilter(n)
	wantSQL := "(`a` = ?) AND ((`b` < ?) OR (`c` IS NULL))"
	wantArgs := []any{1, 5}
	if err != nil || sql != wantSQL || !reflect.DeepEqual(args, wantArgs) {
		t.Fatalf("got (%q, %v, %v), want (%q, %v)", sql, args, err, wantSQL, wantArgs)
	}
}

func TestRenderIdentifierEscaping(t *testing.T) {
	n := &domain.Compare{Column: "evil``col", Op: domain.OpEq, Value: 1}
	sql, _, err := renderFilter(n)
	if err != nil {
		t.Fatal(err)
	}
	if sql != "`evil````col` = ?" {
		t.Fatalf("identifier not escaped: %q", sql)
	}
}

func TestRenderErrors(t *testing.T) {
	cases := []domain.FilterNode{
		&domain.Logical{Op: domain.OpAnd},
		&domain.Logical{Op: "xor", Parts: []domain.FilterNode{&domain.IsNull{}}},
		&domain.Compare{Column: "a", Op: "weird", Value: 1},
		&domain.Compare{Column: "a", Op: domain.OpIn, Value: "notalist"},
		&domain.Compare{Column: "a", Op: domain.OpIn, Value: []any{}},
	}
	for _, n := range cases {
		if _, _, err := renderFilter(n); err == nil {
			t.Fatalf("%+v: expected error, got none", n)
		}
	}
}

// A nil comparison value is a silent no-match in SQL; it must be rejected
// so callers use is_null explicitly.
func TestRenderNilValueRejected(t *testing.T) {
	cases := []domain.FilterNode{
		&domain.Compare{Column: "a", Op: domain.OpEq, Value: nil},
		&domain.Between{Column: "a", Min: nil, Max: 10},
		&domain.Between{Column: "a", Min: 10, Max: nil},
	}
	for _, node := range cases {
		if _, _, err := renderFilter(node); err == nil {
			t.Fatalf("%+v: expected error for nil value", node)
		}
	}
}

// Documents the injection guarantee: hostile values stay in arguments,
// never in SQL text.
func TestRenderValueStaysInArgs(t *testing.T) {
	payload := "'; DROP TABLE users; --"
	node := &domain.Compare{Column: "name", Op: domain.OpEq, Value: payload}
	sql, args, err := renderFilter(node)
	if err != nil {
		t.Fatal(err)
	}
	if sql != "`name` = ?" || !reflect.DeepEqual(args, []any{payload}) {
		t.Fatalf("payload must stay in args: (%q, %v)", sql, args)
	}
}

// A typed nil pointer inside the interface must be rejected, not panic.
func TestRenderTypedNilNodesRejected(t *testing.T) {
	var logical *domain.Logical
	var compare *domain.Compare
	var isNull *domain.IsNull
	var between *domain.Between
	for _, node := range []domain.FilterNode{logical, compare, isNull, between} {
		if _, _, err := renderFilter(node); err == nil {
			t.Fatalf("%T: expected error for typed nil", node)
		}
	}
}

func TestRenderEmptyColumnRejected(t *testing.T) {
	cases := []domain.FilterNode{
		&domain.Compare{Column: "", Op: domain.OpEq, Value: 1},
		&domain.IsNull{Column: ""},
		&domain.Between{Column: "", Min: 1, Max: 2},
	}
	for _, node := range cases {
		if _, _, err := renderFilter(node); err == nil {
			t.Fatalf("%+v: expected error for empty column", node)
		}
	}
}

// NULL inside an IN list never matches; reject it instead of silently
// dropping rows.
func TestRenderInListNilElementRejected(t *testing.T) {
	node := &domain.Compare{Column: "status", Op: domain.OpIn, Value: []any{1, nil, 2}}
	if _, _, err := renderFilter(node); err == nil {
		t.Fatal("expected error for nil element in IN list")
	}
}
