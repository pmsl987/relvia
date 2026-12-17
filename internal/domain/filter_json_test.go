package domain

import (
	"encoding/json"
	"testing"
)

func TestQuerySpecFilterDecode(t *testing.T) {
	raw := `{"conn_id":"c1","schema":"shop","table":"orders",
		"filter":{"kind":"logical","op":"and","parts":[
			{"kind":"compare","column":"status","op":"in","value":["a","b"]},
			{"kind":"logical","op":"or","parts":[
				{"kind":"compare","column":"age","op":"gt","value":18},
				{"kind":"is_null","column":"deleted_at"}
			]}
		]},
		"order":[{"column":"id","dir":"desc"}],"page":{"offset":0,"limit":50}}`
	var spec QuerySpec
	if err := json.Unmarshal([]byte(raw), &spec); err != nil {
		t.Fatalf("decode: %v", err)
	}
	logical, ok := spec.Filter.(*Logical)
	if !ok || logical.Op != OpAnd || len(logical.Parts) != 2 {
		t.Fatalf("root wrong: %+v", spec.Filter)
	}
	compare := logical.Parts[0].(*Compare)
	if compare.Column != "status" || compare.Op != OpIn || len(compare.Value.([]any)) != 2 {
		t.Fatalf("compare wrong: %+v", compare)
	}
	nested := logical.Parts[1].(*Logical)
	if nested.Op != OpOr || len(nested.Parts) != 2 {
		t.Fatalf("nested wrong: %+v", nested)
	}
	if spec.Order[0].Dir != SortDesc || spec.Page.Limit != 50 {
		t.Fatalf("scalar fields wrong: %+v", spec)
	}
}

// The decode's golden sample: every QuerySpec field appears, so a
// field dropped from the custom decoder (the interface field's
// discriminator must be carried by hand) fails here instead of
// silently never decoding again.
func TestQuerySpecDecodeCarriesEveryField(t *testing.T) {
	raw := `{"conn_id":"c1","schema":"shop","table":"orders",
		"columns":["id","total"],
		"where":"total > 0",
		"order":[{"column":"id","dir":"desc"}],
		"cursor":{"columns":["id"],"values":[7]},
		"page":{"offset":10,"limit":50},
		"query_id":"q-1",
		"include_total":true}`
	var spec QuerySpec
	if err := json.Unmarshal([]byte(raw), &spec); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if spec.ConnID != "c1" || spec.Schema != "shop" || spec.Table != "orders" {
		t.Fatalf("identity fields wrong: %+v", spec)
	}
	if len(spec.Columns) != 2 || spec.Columns[1] != "total" {
		t.Fatalf("columns wrong: %+v", spec.Columns)
	}
	if spec.Where != "total > 0" {
		t.Fatalf("where wrong: %q", spec.Where)
	}
	if spec.Order[0].Dir != SortDesc {
		t.Fatalf("order wrong: %+v", spec.Order)
	}
	if spec.Cursor == nil || len(spec.Cursor.Columns) != 1 || len(spec.Cursor.Values) != 1 {
		t.Fatalf("cursor wrong: %+v", spec.Cursor)
	}
	if spec.Page.Offset != 10 || spec.Page.Limit != 50 {
		t.Fatalf("page wrong: %+v", spec.Page)
	}
	if spec.QueryID != "q-1" || !spec.IncludeTotal {
		t.Fatalf("bookkeeping fields wrong: %+v", spec)
	}
}

func TestQuerySpecFilterDecodeRejects(t *testing.T) {
	for _, raw := range []string{
		`{"table":"t","filter":{"kind":"nope"}}`,
		`{"table":"t","filter":{"kind":"logical","parts":[{"kind":"nope"}]}}`,
	} {
		var spec QuerySpec
		if err := json.Unmarshal([]byte(raw), &spec); err == nil {
			t.Fatalf("expected error for %s", raw)
		}
	}
}
