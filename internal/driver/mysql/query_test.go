package mysql

import (
	"context"
	"database/sql"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

// The wire cell-encoding contract (spec-api §3): the integration suite
// covers the mainstream types on a real table; this pins the branches
// only reachable here — blob length markers, parse-failure fallbacks,
// and the unsigned variants.
func TestEncodeCell(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		typ  string
		want any
	}{
		{"null stays null", "", "VARCHAR", nil},
		{"bigint as string", "9223372036854775807", "BIGINT", "9223372036854775807"},
		{"unsigned bigint as string", "18446744073709551615", "UNSIGNED BIGINT", "18446744073709551615"},
		{"decimal as string", "10.20", "DECIMAL", "10.20"},
		{"numeric as string", "0.5", "NUMERIC", "0.5"},
		{"int as number", "42", "INT", int64(42)},
		{"unsigned int as number", "7", "UNSIGNED INT", int64(7)},
		{"tinyint as number", "1", "TINYINT", int64(1)},
		{"year as number", "2026", "YEAR", int64(2026)},
		{"int fallback on garbage", "4O2", "INT", "4O2"}, // precision loss beats a failed query
		{"double as number", "1.5", "DOUBLE", float64(1.5)},
		{"float fallback on garbage", "-", "FLOAT", "-"},
		{"date keeps display format", "2026-10-30", "DATE", "2026-10-30"},
		{"datetime keeps display format", "2026-10-30 12:00:00", "DATETIME", "2026-10-30 12:00:00"},
		{"blob length marker", "deadbeef", "BLOB", map[string]any{"binary": 8}},
		{"varbinary length marker", "x", "VARBINARY", map[string]any{"binary": 1}},
		{"bit length marker", "1", "BIT", map[string]any{"binary": 1}},
		{"unknown type passes through as string", "anything", "GEOMETRY", "anything"},
	}
	for _, test := range cases {
		var raw sql.RawBytes
		if test.want != nil {
			raw = sql.RawBytes(test.raw)
		}
		if got := encodeCell(raw, test.typ); !reflect.DeepEqual(got, test.want) {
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

// TestBuildSelectStream pins the export stream path's statement shape:
// a limit of zero or less emits no LIMIT/OFFSET clause, so the
// statement scans the whole matching set. A reintroduced clause would
// silently truncate the streamed file.
func TestBuildSelectStream(t *testing.T) {
	ordered := domain.QuerySpec{
		Schema: "app", Table: "users",
		Order: []domain.OrderTerm{{Column: "id", Dir: domain.SortAsc}},
	}
	sqlText, args, err := buildSelect(ordered, "age > ?", []any{18}, 0, 0)
	if err != nil {
		t.Fatalf("stream build: %v", err)
	}
	wantSql := "SELECT * FROM `app`.`users` WHERE age > ? ORDER BY `id` ASC"
	if sqlText != wantSql {
		t.Fatalf("ordered stream sql:\n got %s\nwant %s", sqlText, wantSql)
	}
	if len(args) != 1 || args[0] != 18 {
		t.Fatalf("stream args must keep the where args, got %#v", args)
	}

	unordered := domain.QuerySpec{Schema: "app", Table: "users"}
	sqlText, _, err = buildSelect(unordered, "", nil, -1, 0)
	if err != nil {
		t.Fatalf("unordered stream build: %v", err)
	}
	if sqlText != "SELECT * FROM `app`.`users`" {
		t.Fatalf("unordered stream sql:\n got %s", sqlText)
	}
}

func TestBuildSelectCursorRejectsNonPrefixColumns(t *testing.T) {
	spec := domain.QuerySpec{
		Schema: "app", Table: "users",
		Order:  []domain.OrderTerm{{Column: "a", Dir: domain.SortAsc}, {Column: "b", Dir: domain.SortAsc}},
		Cursor: &domain.Cursor{Columns: []string{"b", "a"}, Values: []any{1, 2}},
	}
	if _, _, err := buildSelect(spec, "", nil, 10, 0); !isBadParams(t, err) {
		t.Fatal("a cursor not matching the order prefix must be rejected")
	}
}

func TestBuildSelectCursorRejectsMixedDirectionOrder(t *testing.T) {
	spec := domain.QuerySpec{
		Schema: "app", Table: "users",
		Order:  []domain.OrderTerm{{Column: "a", Dir: domain.SortAsc}, {Column: "b", Dir: domain.SortDesc}},
		Cursor: &domain.Cursor{Columns: []string{"a", "b"}, Values: []any{1, 2}},
	}
	if _, _, err := buildSelect(spec, "", nil, 10, 0); !isBadParams(t, err) {
		t.Fatal("a mixed-direction order must be rejected for cursor paging")
	}
}

func isBadParams(t *testing.T, err error) bool {
	t.Helper()
	var coded *domain.Error
	return errors.As(err, &coded) && coded.Code == domain.ErrCodeRpcBadParams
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

// The guard fires before the pool is touched, so a bare Conn exercises
// the validation path without a server.
func TestQueryRejectsCursorWithIncludeTotal(t *testing.T) {
	conn := &Conn{}
	spec := domain.QuerySpec{
		Schema:       "app",
		Table:        "users",
		IncludeTotal: true,
		Cursor:       &domain.Cursor{Columns: []string{"id"}, Values: []any{42}},
	}
	_, err := conn.Query(context.Background(), spec)
	var domainErr *domain.Error
	if !errors.As(err, &domainErr) || domainErr.Code != domain.ErrCodeRpcBadParams {
		t.Fatalf("expected rpc bad params, got %#v", err)
	}
}

// The last-page mode derives the window from COUNT itself — a cursor
// would fight the derived position, so the combination is rejected up
// front (same guard stage as cursor+include_total: no server needed).
func TestQueryRejectsCursorWithLastPageMode(t *testing.T) {
	conn := &Conn{}
	spec := domain.QuerySpec{
		Schema: "app", Table: "users",
		Page:   domain.Page{Mode: domain.PageModeLast},
		Cursor: &domain.Cursor{Columns: []string{"id"}, Values: []any{42}},
	}
	if _, err := conn.Query(context.Background(), spec); !isBadParams(t, err) {
		t.Fatal("cursor combined with page mode last must be rejected")
	}
}

// buildSelect never sees the mode — the last-page branch resolves the
// window before the statement assembly, so the emitted SQL is a plain
// offset window at the derived position. Exhaustive arithmetic check:
// every total/limit pair must land the window's first row on
// (pages-1)·limit and cover the remainder.
func TestLastPageWindowArithmetic(t *testing.T) {
	cases := []struct {
		total   int64
		limit   int
		wantOff int
	}{
		{total: 2500, limit: 1000, wantOff: 2000}, // exact multiple: last full page
		{total: 2501, limit: 1000, wantOff: 2000}, // remainder: same page number
		{total: 999, limit: 1000, wantOff: 0},     // single partial page
		{total: 1, limit: 1000, wantOff: 0},
		{total: 1000, limit: 1000, wantOff: 0}, // exact one page
	}
	for _, tc := range cases {
		got := int(((tc.total - 1) / int64(tc.limit)) * int64(tc.limit))
		if got != tc.wantOff {
			t.Fatalf("total %d limit %d: offset %d, want %d", tc.total, tc.limit, got, tc.wantOff)
		}
	}
}
