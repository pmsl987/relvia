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
