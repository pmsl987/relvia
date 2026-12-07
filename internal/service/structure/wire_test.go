package structure

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

// The wire contract's lock: the frontend's hand-written payload and
// this layer's request shapes must agree field-by-field with the
// domain types the driver actually decodes. A golden JSON document
// round-trips through both request types; a missing or renamed field
// unmarshals to a zero value and the assertions go red.

const draftGolden = `{
	"connection_id": "c1",
	"snapshot": ` + snapshotGolden + `,
	"table_comment": "the orders table",
	"engine": "InnoDB",
	"charset": "utf8mb4",
	"collation": "utf8mb4_0900_ai_ci",
	"row_format": "DYNAMIC",
	"auto_increment": "1000",
	"primary_columns": ["id"],
	"columns": [
		{
			"origin": "id",
			"name": "id",
			"type": "int unsigned",
			"nullable": false,
			"default": null,
			"comment": "key",
			"primary": true,
			"auto_increment": "on",
			"on_update": "CURRENT_TIMESTAMP",
			"charset": "",
			"collation": "",
			"invisible": "on"
		},		{
			"origin": "",
			"name": "note",
			"type": "varchar(200)",
			"nullable": true,
			"default": "",
			"comment": "",
			"charset": "utf8mb4",
			"collation": "utf8mb4_0900_ai_ci"
		}
	],
	"indexes": [
		{
			"origin": "idx_label",
			"name": "idx_label_v2",
			"kind": "hash",
			"unique": true,
			"parts": [
				{"column": "label", "prefix": 10, "desc": true},
				{"expression": "(id + 1)"}
			],
			"invisible": "on",
			"comment": "rebuilt"
		}
	],
	"foreign_keys": [
		{
			"origin": "fk_customer",
			"name": "fk_customer",
			"columns": ["customer_id"],
			"ref_table": "customers",
			"ref_columns": ["id"],
			"on_update": "cascade",
			"on_delete": "set null"
		}
	],
	"checks": [
		{
			"origin": "orders_chk_1",
			"name": "orders_chk_1",
			"expression": "total >= 0",
			"enforced": false
		}
	],
	"triggers": [
		{
			"origin": "orders_trg_1",
			"name": "orders_trg_1",
			"timing": "BEFORE",
			"event": "INSERT",
			"body": "SET NEW.updated_at = CURRENT_TIMESTAMP"
		}
	]
}`

// The snapshot's golden: every family in its richest shape — the
// three-state default, the charset pair, a generated column, a
// spatial SRID, both key-part spellings, the trigger's order slot.
// Plan and apply embed it; a missing or renamed field decodes to a
// zero value and the assertions go red.
const snapshotGolden = `{
	"schema": "shop",
	"table": "orders",
	"options": {
		"engine": "InnoDB",
		"charset": "utf8mb4",
		"collation": "utf8mb4_0900_ai_ci",
		"row_format": "Dynamic",
		"comment": "the orders table"
	},
	"primary_key": ["id", "tenant_id"],
	"columns": [
		{
			"name": "id",
			"type": "int unsigned",
			"nullable": false,
			"comment": "key",
			"extra": "auto_increment"
		},		{
			"name": "label",
			"type": "varchar(200)",
			"nullable": true,
			"comment": "",
			"default": "0",
			"extra": "",
			"charset": "utf8mb4",
			"collation": "utf8mb4_0900_ai_ci"
		},		{
			"name": "shape",
			"type": "point",
			"nullable": true,
			"comment": "",
			"extra": "",
			"srid": 4326
		},		{
			"name": "total",
			"type": "int",
			"nullable": false,
			"comment": "",
			"extra": "STORED GENERATED",
			"generation_expression": "price * qty"
		}
	],
	"indexes": [
		{
			"name": "idx_label",
			"primary": false,
			"unique": true,
			"kind": "BTREE",
			"parts": [
				{"column": "label", "prefix": 10, "desc": true},
				{"expression": "id + 1"}
			],
			"invisible": true,
			"comment": "rebuilt"
		}
	],
	"foreign_keys": [
		{
			"name": "fk_customer",
			"columns": ["customer_id"],
			"ref_table": "customers",
			"ref_columns": ["id"],
			"on_update": "CASCADE",
			"on_delete": "SET NULL"
		}
	],
	"checks": [
		{
			"name": "orders_chk_1",
			"expression": "total >= 0",
			"enforced": false
		}
	],
	"triggers": [
		{
			"name": "orders_trg_1",
			"timing": "BEFORE",
			"event": "INSERT",
			"body": "SET NEW.updated_at = CURRENT_TIMESTAMP",
			"order": 1
		}
	]
}`

func assertSnapshotWireShape(t *testing.T, snapshot domain.StructureSnapshot) {
	t.Helper()
	if snapshot.Schema != "shop" || snapshot.Table != "orders" {
		t.Errorf("snapshot identity drifted: %+v", snapshot)
	}
	options := snapshot.Options
	if options.Engine != "InnoDB" || options.Charset != "utf8mb4" || options.Collation != "utf8mb4_0900_ai_ci" ||
		options.RowFormat != "Dynamic" || options.Comment != "the orders table" {
		t.Errorf("options lost: %+v", options)
	}
	if len(snapshot.PrimaryKey) != 2 || snapshot.PrimaryKey[0] != "id" || snapshot.PrimaryKey[1] != "tenant_id" {
		t.Errorf("primary key order lost: %+v", snapshot.PrimaryKey)
	}
	if len(snapshot.Columns) != 4 {
		t.Fatalf("columns lost: %d", len(snapshot.Columns))
	}
	if id := snapshot.Columns[0]; id.Name != "id" || id.Type != "int unsigned" || id.Nullable ||
		id.Extra != "auto_increment" || id.Default != nil {
		t.Errorf("column wire fields drifted: %+v", id)
	}
	if label := snapshot.Columns[1]; label.Default == nil || *label.Default != "0" ||
		label.Charset != "utf8mb4" || label.Collation != "utf8mb4_0900_ai_ci" {
		t.Errorf("the column's default and charset pair lost: %+v", label)
	}
	if shape := snapshot.Columns[2]; shape.Srid != 4326 {
		t.Errorf("the spatial SRID lost: %+v", shape)
	}
	if total := snapshot.Columns[3]; total.GenerationExpression == "" {
		t.Errorf("the generation expression lost: %+v", total)
	}
	if len(snapshot.Indexes) != 1 {
		t.Fatalf("indexes lost: %d", len(snapshot.Indexes))
	}
	index := snapshot.Indexes[0]
	if index.Name != "idx_label" || index.Primary || !index.Unique || index.Kind != "BTREE" ||
		!index.Invisible || index.Comment != "rebuilt" {
		t.Errorf("index wire fields drifted: %+v", index)
	}
	if len(index.Parts) != 2 {
		t.Fatalf("index parts lost: %d", len(index.Parts))
	}
	if index.Parts[0].Column != "label" || index.Parts[0].Prefix == nil || *index.Parts[0].Prefix != 10 || !index.Parts[0].Desc {
		t.Errorf("the column part drifted: %+v", index.Parts[0])
	}
	if index.Parts[1].Expression != "id + 1" || index.Parts[1].Column != "" {
		t.Errorf("the expression part drifted: %+v", index.Parts[1])
	}
	if fk := snapshot.ForeignKeys[0]; fk.Name != "fk_customer" || fk.RefTable != "customers" ||
		len(fk.Columns) != 1 || fk.Columns[0] != "customer_id" || len(fk.RefColumns) != 1 ||
		fk.OnUpdate != "CASCADE" || fk.OnDelete != "SET NULL" {
		t.Errorf("foreign key drifted: %+v", fk)
	}
	if check := snapshot.Checks[0]; check.Name != "orders_chk_1" || check.Expression != "total >= 0" || check.Enforced {
		t.Errorf("check drifted: %+v", check)
	}
	if trigger := snapshot.Triggers[0]; trigger.Name != "orders_trg_1" || trigger.Order != 1 {
		t.Errorf("trigger drifted: %+v", trigger)
	}
}

func TestReadRequestWireShape(t *testing.T) {
	const golden = `{"connection_id": "c1", "schema": "shop", "table": "orders"}`
	var request ReadRequest
	if err := json.Unmarshal([]byte(golden), &request); err != nil {
		t.Fatalf("read request does not decode the frontend's payload: %v", err)
	}
	if request.ConnID != "c1" || request.Schema != "shop" || request.Table != "orders" {
		t.Errorf("read routing fields drifted: %+v", request)
	}
}

func TestPlanRequestWireShape(t *testing.T) {
	var request PlanRequest
	if err := json.Unmarshal([]byte(draftGolden), &request); err != nil {
		t.Fatalf("plan request does not decode the frontend's payload: %v", err)
	}
	if request.ConnID != "c1" {
		t.Errorf("routing fields drifted: %+v", request.StructureDraft)
	}
	assertSnapshotWireShape(t, request.Snapshot)
	draft := request.StructureDraft
	if draft.TableComment == nil || *draft.TableComment != "the orders table" {
		t.Errorf("table_comment lost: %+v", draft.TableComment)
	}
	if draft.Engine == nil || *draft.Engine != "InnoDB" {
		t.Errorf("engine lost: %+v", draft.Engine)
	}
	if draft.Charset == nil || *draft.Charset != "utf8mb4" {
		t.Errorf("charset lost: %+v", draft.Charset)
	}
	if draft.Collation == nil || *draft.Collation != "utf8mb4_0900_ai_ci" {
		t.Errorf("collation lost: %+v", draft.Collation)
	}
	if draft.RowFormat == nil || *draft.RowFormat != "DYNAMIC" {
		t.Errorf("row_format lost: %+v", draft.RowFormat)
	}
	if draft.AutoIncrement == nil || *draft.AutoIncrement != "1000" {
		t.Errorf("auto_increment lost: %+v", draft.AutoIncrement)
	}
	if len(draft.PrimaryColumns) != 1 || draft.PrimaryColumns[0] != "id" {
		t.Errorf("primary_columns lost: %+v", draft.PrimaryColumns)
	}
	if len(draft.Columns) != 2 {
		t.Fatalf("columns lost: %d", len(draft.Columns))
	}
	id := draft.Columns[0]
	// nullable carries the draft's raw flag; the primary member's NOT
	// NULL is the server's own rule, not a wire transformation.
	if id.Origin != "id" || id.Name != "id" || id.Type != "int unsigned" || id.Nullable || !id.Primary {
		t.Errorf("column wire fields drifted: %+v", id)
	}
	if id.Comment != "key" || id.AutoIncrement != "on" ||
		id.OnUpdate != "CURRENT_TIMESTAMP" || id.Invisible != "on" {
		t.Errorf("the staged column attributes lost: %+v", id)
	}
	note := draft.Columns[1]
	if note.Default == nil || *note.Default != "" {
		t.Errorf("the empty-string default (DEFAULT '') collapsed: %+v", note.Default)
	}
	if note.Charset != "utf8mb4" || note.Collation != "utf8mb4_0900_ai_ci" {
		t.Errorf("charset pair lost: %+v", note)
	}
	if len(draft.Indexes) != 1 {
		t.Fatalf("indexes lost: %d", len(draft.Indexes))
	}
	index := draft.Indexes[0]
	if index.Origin != "idx_label" || index.Name != "idx_label_v2" || index.Kind != "hash" {
		t.Errorf("index wire fields drifted: %+v", index)
	}
	if index.Unique == nil || !*index.Unique {
		t.Errorf("the unique pointer lost: %+v", index.Unique)
	}
	if len(index.Parts) != 2 {
		t.Fatalf("index parts lost: %d", len(index.Parts))
	}
	if index.Parts[0].Column != "label" || index.Parts[0].Prefix != 10 || !index.Parts[0].Desc {
		t.Errorf("the column part drifted: %+v", index.Parts[0])
	}
	if index.Parts[1].Expression != "(id + 1)" || index.Parts[1].Column != "" {
		t.Errorf("the expression part drifted: %+v", index.Parts[1])
	}
	if index.Invisible != "on" || index.Comment == nil || *index.Comment != "rebuilt" {
		t.Errorf("index decorations drifted: %+v", index)
	}
	if len(draft.ForeignKeys) != 1 {
		t.Fatalf("foreign keys lost: %d", len(draft.ForeignKeys))
	}
	fk := draft.ForeignKeys[0]
	if fk.Origin != "fk_customer" || fk.Name != "fk_customer" || len(fk.Columns) != 1 || fk.Columns[0] != "customer_id" {
		t.Errorf("fk columns drifted: %+v", fk)
	}
	if fk.RefTable != "customers" || len(fk.RefColumns) != 1 || fk.RefColumns[0] != "id" {
		t.Errorf("fk reference drifted: %+v", fk)
	}
	if fk.OnUpdate != "cascade" || fk.OnDelete != "set null" {
		t.Errorf("fk actions drifted: %+v", fk)
	}
	if len(draft.Checks) != 1 {
		t.Fatalf("checks lost: %d", len(draft.Checks))
	}
	check := draft.Checks[0]
	if check.Origin != "orders_chk_1" || check.Name != "orders_chk_1" || check.Expression != "total >= 0" {
		t.Errorf("check wire fields drifted: %+v", check)
	}
	// The enforced pointer: false is a real edit and must not collapse
	// into the untouched nil.
	if check.Enforced == nil || *check.Enforced {
		t.Errorf("the enforced pointer lost: %+v", check.Enforced)
	}
	if len(draft.Triggers) != 1 {
		t.Fatalf("triggers lost: %d", len(draft.Triggers))
	}
	trigger := draft.Triggers[0]
	if trigger.Origin != "orders_trg_1" || trigger.Name != "orders_trg_1" {
		t.Errorf("trigger name fields drifted: %+v", trigger)
	}
	if trigger.Timing != "BEFORE" || trigger.Event != "INSERT" {
		t.Errorf("trigger words drifted: %+v", trigger)
	}
	if trigger.Body != "SET NEW.updated_at = CURRENT_TIMESTAMP" {
		t.Errorf("trigger body drifted: %+v", trigger)
	}
}

func TestApplyRequestWireShape(t *testing.T) {
	const golden = `{
		"connection_id": "c1",
		"query_id": "q-9",
		"confirm_hash": "ab12",
		"snapshot": ` + snapshotGolden + `,
		"columns": [{"origin": "id", "name": "id", "type": "int", "nullable": false, "comment": ""}]
	}`
	var request ApplyRequest
	if err := json.Unmarshal([]byte(golden), &request); err != nil {
		t.Fatalf("apply request does not decode the frontend's payload: %v", err)
	}
	if request.QueryID != "q-9" || request.ConfirmHash != "ab12" {
		t.Errorf("apply routing fields drifted: %+v", request)
	}
	assertSnapshotWireShape(t, request.Snapshot)
	if len(request.StructureDraft.Columns) != 1 {
		t.Fatalf("apply draft columns lost: %d", len(request.StructureDraft.Columns))
	}
}

// The apply result is the failed-apply chain's source: the frontend
// reads statuses[i].error.params.reason / detail / code verbatim. A
// field renamed here would silently decode to zero on the client.
func TestApplyResultWireShape(t *testing.T) {
	result := domain.StructureApplyResult{
		Statuses: []domain.StructureStatementStatus{
			{Index: 0, Status: domain.StructureStatusApplied},
			{
				Index:  1,
				Status: domain.StructureStatusFailed,
				Error: domain.NewError(domain.ErrCodeQueryApplyFailed,
					map[string]interface{}{"reason": "Error 1075: ...", "err_code": float64(1075), "where": "2"},
					""),
			},
			{Index: 2, Status: domain.StructureStatusSkipped},
		},
		Applied: 1,
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var wire struct {
		Statuses []struct {
			Index  int    `json:"index"`
			Status string `json:"status"`
			Error  *struct {
				Code   string         `json:"code"`
				Params map[string]any `json:"params"`
				Detail string         `json:"detail"`
			} `json:"error"`
		} `json:"statuses"`
		Applied int `json:"applied"`
	}
	if err := json.Unmarshal(encoded, &wire); err != nil {
		t.Fatalf("the apply result does not round-trip: %v", err)
	}
	if len(wire.Statuses) != 3 || wire.Applied != 1 {
		t.Fatalf("statuses drifted: %+v", wire)
	}
	failed := wire.Statuses[1]
	if failed.Status != "failed" || failed.Error == nil {
		t.Fatalf("the failed status lost its error: %+v", failed)
	}
	if failed.Error.Code != domain.ErrCodeQueryApplyFailed {
		t.Errorf("error code drifted: %s", failed.Error.Code)
	}
	if failed.Error.Params["reason"] != "Error 1075: ..." {
		t.Errorf("params.reason drifted: %+v", failed.Error.Params)
	}
	if !strings.Contains(failed.Error.Params["reason"].(string), "1075") {
		t.Errorf("the raw reason lost: %+v", failed.Error.Params)
	}
}
