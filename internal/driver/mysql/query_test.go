package mysql

import (
	"database/sql"
	"testing"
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
