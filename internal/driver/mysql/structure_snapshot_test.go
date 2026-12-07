package mysql

import (
	"encoding/json"
	"reflect"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

// The snapshot's wire round-trip must survive the conversion: what the
// read produced and what the JSON wire carried rebuild the same diff
// base — or a plan would render against a subtly different table than
// the review showed (the NULL charset collapsing to "NULL" text, a
// lost order slot).
func TestSnapshotRoundTripRebuildsTheSameBase(t *testing.T) {
	prefix := 10
	snapshot := domain.StructureSnapshot{
		Schema: "shop", Table: "orders",
		Options: domain.StructureSnapshotOptions{
			Engine: "InnoDB", Charset: "utf8mb4", Collation: "utf8mb4_0900_ai_ci",
			RowFormat: "Dynamic", Comment: "words",
		},
		PrimaryKey: []string{"id"},
		Columns: []domain.StructureSnapshotColumn{
			{Name: "id", Type: "int unsigned", Extra: "auto_increment"},
			{Name: "note", Type: "varchar(10)", Nullable: true, Charset: "utf8mb4",
				Collation: "utf8mb4_0900_ai_ci", Default: ptrString("")},
			{Name: "shape", Type: "point", Srid: 4326},
		},
		Indexes: []domain.StructureSnapshotIndex{{
			Name: "idx", Unique: true, Kind: "BTREE", Comment: "c",
			Parts: []domain.StructureSnapshotIndexPart{
				{Column: "note", Prefix: &prefix, Desc: true},
				{Expression: "id + 1"},
			},
		}},
		ForeignKeys: []domain.ForeignKeyMeta{{
			Name: "fk", Columns: []string{"a"}, RefTable: "t", RefColumns: []string{"id"},
		}},
		Checks:   []domain.CheckMeta{{Name: "chk", Expression: "a > 0", Enforced: true}},
		Triggers: []domain.StructureSnapshotTrigger{{Name: "trg", Timing: "BEFORE", Event: "INSERT", Body: "S", Order: 3}},
	}
	wire, err := json.Marshal(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	var decoded domain.StructureSnapshot
	if err := json.Unmarshal(wire, &decoded); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(snapshotToInputs(snapshot), snapshotToInputs(decoded)) {
		t.Fatal("the wire round-trip must rebuild the same diff base")
	}

	// The absent collation stays absent: "" is the wire's NULL, not a
	// collation name — the conversion must keep it NULL, not hand the
	// diff a bogus valid pair.
	inputs := snapshotToInputs(decoded)
	if inputs.columns[0].Charset.Valid || inputs.columns[0].Collation.Valid {
		t.Fatalf("the NULL charset pair must stay NULL: %+v", inputs.columns[0])
	}
	if !inputs.columns[1].Charset.Valid || inputs.columns[1].Collation.String != "utf8mb4_0900_ai_ci" {
		t.Fatalf("the named pair must stay valid: %+v", inputs.columns[1])
	}
	if inputs.triggers[0].Order != 3 {
		t.Fatalf("the trigger's order slot must survive: %+v", inputs.triggers[0])
	}
	if prefixOf := inputs.indexes[0].Parts[0].Prefix; prefixOf == nil || *prefixOf != 10 {
		t.Fatalf("the key-part prefix must survive: %+v", inputs.indexes[0].Parts[0])
	}
}
