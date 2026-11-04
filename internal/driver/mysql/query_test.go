package mysql

import (
	"database/sql"
	"errors"
	"strings"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

// The wire cell-encoding contract (spec-api §3): the integration suite
// covers the mainstream types on a live table; this pins the branches
// only reachable here — blob suppression, parse-failure fallbacks, and
// the unsigned variants.
func TestEncodeCell(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		typ  string
		want any
	}{
		{"null stays null", "", "VARCHAR", nil},
		{"bigint as string", "9223372036854775807", "BIGINT", "9223372036854775807"},
		{"unsigned bigint as string", "18446744073709551615", "BIGINT UNSIGNED", "18446744073709551615"},
		{"decimal as string", "10.20", "DECIMAL", "10.20"},
		{"numeric as string", "0.5", "NUMERIC", "0.5"},
		{"int as number", "42", "INT", int64(42)},
		{"unsigned int as number", "7", "INT UNSIGNED", int64(7)},
		{"tinyint as number", "1", "TINYINT", int64(1)},
		{"year as number", "2026", "YEAR", int64(2026)},
		{"int fallback on garbage", "4O2", "INT", "4O2"}, // precision loss beats a failed query
		{"double as number", "1.5", "DOUBLE", float64(1.5)},
		{"float fallback on garbage", "-", "FLOAT", "-"},
		{"date keeps display format", "2026-10-30", "DATE", "2026-10-30"},
		{"datetime keeps display format", "2026-10-30 12:00:00", "DATETIME", "2026-10-30 12:00:00"},
		{"blob suppressed", "deadbeef", "BLOB", nil},
		{"varbinary suppressed", "x", "VARBINARY", nil},
		{"bit suppressed", "1", "BIT", nil},
		{"unknown type passes through as string", "anything", "GEOMETRY", "anything"},
	}
	for _, test := range cases {
		var raw sql.RawBytes
		if test.want != nil {
			raw = sql.RawBytes(test.raw)
		}
		if got := encodeCell(raw, test.typ); got != test.want {
			t.Errorf("%s: encodeCell(%q, %q) = %#v, want %#v", test.name, test.raw, test.typ, got, test.want)
		}
	}
}

// buildSelect is the SQL assembler: these pin the keyset contract — the
// row-constructor predicate, its direction, parenthesization against a
// raw WHERE that may carry top-level OR, OFFSET removal, and the
// rejections that would silently drop rows otherwise.
func TestBuildSelectCursor(t *testing.T) {
	asc := domain.QuerySpec{
		Schema: "app", Table: "users",
		Order:  []domain.OrderTerm{{Column: "created_at", Dir: domain.SortAsc}, {Column: "id", Dir: domain.SortAsc}},
		Cursor: &domain.Cursor{Columns: []string{"created_at", "id"}, Values: []any{"2026-01-01", 42}},
	}
	sqlText, args, err := buildSelect(asc, "name = 'a OR b'", nil, 1000, 40000)
	if err != nil {
		t.Fatalf("cursor build: %v", err)
	}
	wantSql := "SELECT * FROM `app`.`users` WHERE (name = 'a OR b') AND (`created_at`, `id`) > (?, ?) ORDER BY `created_at` ASC, `id` ASC LIMIT 1000"
	if sqlText != wantSql {
		t.Fatalf("asc sql:\n got %s\nwant %s", sqlText, wantSql)
	}
	if len(args) != 2 || args[0] != "2026-01-01" || args[1] != 42 {
		t.Fatalf("cursor args must follow the where args, got %#v", args)
	}

	desc := asc
	desc.Order = []domain.OrderTerm{{Column: "id", Dir: domain.SortDesc}}
	desc.Cursor = &domain.Cursor{Columns: []string{"id"}, Values: []any{42}}
	sqlText, _, err = buildSelect(desc, "", nil, 1000, 0)
	if err != nil {
		t.Fatalf("desc build: %v", err)
	}
	if !strings.Contains(sqlText, "(`id`) < (?)") {
		t.Fatalf("desc cursor must compare with <, got %s", sqlText)
	}

	rejections := []struct {
		name   string
		mutate func(spec *domain.QuerySpec)
	}{
		{"no order", func(spec *domain.QuerySpec) { spec.Order = nil }},
		{"column/value mismatch", func(spec *domain.QuerySpec) {
			spec.Cursor = &domain.Cursor{Columns: []string{"a", "b"}, Values: []any{1}}
		}},
		{"null value", func(spec *domain.QuerySpec) {
			spec.Cursor = &domain.Cursor{Columns: []string{"a"}, Values: []any{nil}}
		}},
	}
	for _, rejection := range rejections {
		spec := asc
		rejection.mutate(&spec)
		_, _, rejectErr := buildSelect(spec, "", nil, 1000, 0)
		if rejectErr == nil {
			t.Fatalf("%s: expected rejection", rejection.name)
		}
		var domainErr *domain.Error
		if !errors.As(rejectErr, &domainErr) || domainErr.Code != domain.ErrCodeRpcBadParams {
			t.Fatalf("%s: expected rpc bad params, got %#v", rejection.name, rejectErr)
		}
	}
}

// Without a cursor the statement is unchanged: OFFSET windows keep
// working for callers that page by position (FK dialogs, small lists).
func TestBuildSelectOffsetWindow(t *testing.T) {
	spec := domain.QuerySpec{Schema: "app", Table: "users"}
	sqlText, args, err := buildSelect(spec, "status = ?", []any{"active"}, 50, 100)
	if err != nil {
		t.Fatalf("offset build: %v", err)
	}
	wantSql := "SELECT * FROM `app`.`users` WHERE status = ? LIMIT 50 OFFSET 100"
	if sqlText != wantSql {
		t.Fatalf("offset sql:\n got %s\nwant %s", sqlText, wantSql)
	}
	if len(args) != 1 {
		t.Fatalf("args must pass through, got %#v", args)
	}
}

// The whitelist gate stands before the server: keyword extraction must
// survive comments, whitespace, and case, or a masked write would be
// misclassified as a read.
func TestFirstKeyword(t *testing.T) {
	cases := []struct {
		statement string
		want      string
		ok        bool
	}{
		{"SELECT 1", "SELECT", true},
		{"  select * from t", "SELECT", true},
		{"-- leading comment\nSHOW TABLES", "SHOW", true},
		{"# hash comment\nDESCRIBE t", "DESCRIBE", true},
		{"/* block */ explain select 1", "EXPLAIN", true},
		{"with cte as (select 1) select * from cte", "WITH", true},
		{"UPDATE t SET id = 1", "UPDATE", true},
		{"select(", "SELECT", true}, // parenthesized join, no space
		{"(SELECT 1) UNION (SELECT 2)", "SELECT", true}, // leading parenthesis
		{"", "", false},
		{"-- only a comment", "", false},
		{"/* unterminated", "", false},
	}
	for _, test := range cases {
		keyword, ok := firstKeyword(test.statement)
		if keyword != test.want || ok != test.ok {
			t.Errorf("firstKeyword(%q) = (%q, %v), want (%q, %v)",
				test.statement, keyword, ok, test.want, test.ok)
		}
	}
}
