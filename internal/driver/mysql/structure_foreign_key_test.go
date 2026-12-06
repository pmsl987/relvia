package mysql

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

func currentForeignKey(name string, columns []string, refTable string, refColumns []string, onUpdate, onDelete string) domain.ForeignKeyMeta {
	return domain.ForeignKeyMeta{
		Name: name, Columns: columns, RefTable: refTable, RefColumns: refColumns,
		OnUpdate: onUpdate, OnDelete: onDelete,
	}
}

func TestSameActionFoldsSynonymPair(t *testing.T) {
	if !sameAction("NO ACTION", "RESTRICT") || !sameAction("RESTRICT", "NO ACTION") {
		t.Fatalf("NO ACTION and RESTRICT fold as one behavior")
	}
	if !sameAction("CASCADE", "CASCADE") {
		t.Fatalf("identical words fold")
	}
	if sameAction("NO ACTION", "CASCADE") || sameAction("CASCADE", "SET NULL") {
		t.Fatalf("distinct behaviors must not fold")
	}
}

func TestStagedAction(t *testing.T) {
	if word, err := stagedAction("", "SET NULL", "fk"); err != nil || word != "SET NULL" {
		t.Fatalf("empty stages the current value, got %v %v", word, err)
	}
	if word, err := stagedAction(" set null ", "NO ACTION", "fk"); err != nil || word != "SET NULL" {
		t.Fatalf("case and spacing fold through the vocabulary, got %v %v", word, err)
	}
	if _, err := stagedAction("set default", "RESTRICT", "fk"); err == nil || !strings.Contains(err.Error(), "unsupported action") {
		t.Fatalf("SET DEFAULT must refuse, got %v", err)
	}
	if _, err := stagedAction("DELETE", "RESTRICT", "fk"); err == nil || !strings.Contains(err.Error(), "unsupported action") {
		t.Fatalf("a word outside the vocabulary must refuse, got %v", err)
	}
}

func TestForeignKeyAddClauseSpellsBothActions(t *testing.T) {
	clause := foreignKeyAddClause("fk_orders", []string{"customer_id", "tenant_id"}, "customers", []string{"id", "tenant_id"}, "CASCADE", "SET NULL")
	for _, want := range []string{
		"ADD CONSTRAINT `fk_orders`",
		"FOREIGN KEY (`customer_id`, `tenant_id`)",
		"REFERENCES `customers` (`id`, `tenant_id`)",
		"ON UPDATE CASCADE",
		"ON DELETE SET NULL",
	} {
		if !strings.Contains(clause, want) {
			t.Fatalf("clause %q misses %q", clause, want)
		}
	}
}

// reasonCodeOf reads the plan conflict's structured reason word --
// what the client's locale lookup consumes.
func reasonCodeOf(t *testing.T, err error) string {
	t.Helper()
	var domainErr *domain.Error
	if !errors.As(err, &domainErr) {
		t.Fatalf("want a coded plan error, got %v", err)
	}
	code, _ := domainErr.Params["reason_code"].(string)
	return code
}

// The classification driver: a self-referencing constraint keeps every
// path off the catalog reads, so the plan classifies without a pooled
// connection (nil is safe).
func classifyFk(t *testing.T, current []domain.ForeignKeyMeta, draft []domain.StructureForeignKey, steps []structureStep) (foreignKeyPlan, error) {
	t.Helper()
	conn := &Conn{}
	currentColumns := []columnDefinition{{Name: "a"}, {Name: "b"}}
	return conn.foreignKeyChanges(context.Background(), nil, "s", "t", "InnoDB", current, currentColumns, draft, steps)
}

func TestForeignKeyChangesClassification(t *testing.T) {
	current := []domain.ForeignKeyMeta{
		currentForeignKey("fk_self", []string{"a"}, "t", []string{"a"}, "NO ACTION", "NO ACTION"),
		currentForeignKey("fk_other", []string{"b"}, "other", []string{"id"}, "NO ACTION", "NO ACTION"),
	}

	t.Run("echo renders nothing - renames project the current side", func(t *testing.T) {
		draft := []domain.StructureForeignKey{
			{Origin: "fk_self", Name: "fk_self", Columns: []string{"b"}, RefTable: "t", RefColumns: []string{"b"}},
			{Origin: "fk_other", Name: "fk_other", Columns: []string{"b"}, RefTable: "other", RefColumns: []string{"id"}},
		}
		steps := []structureStep{{kind: domain.StructureKindRename, draft: domain.StructureColumn{Origin: "a", Name: "b"}}}
		plan, err := classifyFk(t, current, draft, steps)
		if err != nil || !plan.empty() {
			t.Fatalf("renamed-through constraints are unchanged, got %v %v", plan, err)
		}
	})

	t.Run("an action change renders the drop+add pair on the same name", func(t *testing.T) {
		current := []domain.ForeignKeyMeta{currentForeignKey("fk_self", []string{"a"}, "t", []string{"a"}, "NO ACTION", "NO ACTION")}
		draft := []domain.StructureForeignKey{
			{Origin: "fk_self", Name: "fk_self", Columns: []string{"a"}, RefTable: "t", RefColumns: []string{"a"}, OnDelete: "cascade"},
		}
		plan, err := classifyFk(t, current, draft, nil)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.drop) != 1 || len(plan.add) != 1 {
			t.Fatalf("want one drop and one add, got %v %v", plan.drop, plan.add)
		}
		if !strings.Contains(plan.drop[0], "fk_self") || !strings.Contains(plan.add[0], "ON DELETE CASCADE") {
			t.Fatalf("pair wrong: %q / %q", plan.drop[0], plan.add[0])
		}
	})

	// The rename path (origin != name) runs the schema-scope name gate,
	// a catalog read — its assertion lives in the integration suite.

	t.Run("an unclaimed current constraint is the whole-grid drop", func(t *testing.T) {
		plan, err := classifyFk(t, current, []domain.StructureForeignKey{
			{Origin: "fk_other", Name: "fk_other", Columns: []string{"b"}, RefTable: "other", RefColumns: []string{"id"}},
		}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.drop) != 1 || !strings.Contains(plan.drop[0], "fk_self") {
			t.Fatalf("the unclaimed constraint must drop, got %v", plan.drop)
		}
	})

	// The name-order emission assertion lives in the integration suite
	// too (new names run the schema-scope gate, a catalog read).

	t.Run("a dropped column claimed by a survivor refuses", func(t *testing.T) {
		current := []domain.ForeignKeyMeta{currentForeignKey("fk_other", []string{"b"}, "other", []string{"id"}, "NO ACTION", "NO ACTION")}
		steps := []structureStep{{kind: domain.StructureKindDrop, column: "b"}}
		// fk_other survives the run (claimed, unchanged) and holds b.
		draft := []domain.StructureForeignKey{
			{Origin: "fk_other", Name: "fk_other", Columns: []string{"b"}, RefTable: "other", RefColumns: []string{"id"}},
		}
		_, err := classifyFk(t, current, draft, steps)
		if err == nil || reasonCodeOf(t, err) != "constraint_column_claimed" {
			t.Fatalf("a surviving constraint must gate the drop, got %v", err)
		}
		// The run dropping that constraint (the row leaves the target
		// set) releases the column.
		if _, err := classifyFk(t, current, nil, steps); err != nil {
			t.Fatalf("a constraint the run drops must release its columns, got %v", err)
		}
	})

	t.Run("a stale origin refuses instead of rebuilding", func(t *testing.T) {
		draft := []domain.StructureForeignKey{
			{Origin: "fk_gone", Name: "fk_gone", Columns: []string{"a"}, RefTable: "t", RefColumns: []string{"a"}},
		}
		_, err := classifyFk(t, current, draft, nil)
		if err == nil || reasonCodeOf(t, err) != "constraint_origin_missing" {
			t.Fatalf("a stale origin must refuse, got %v", err)
		}
	})

	t.Run("the locally provable refusals name their reason codes", func(t *testing.T) {
		cases := []struct {
			name  string
			draft []domain.StructureForeignKey
			want  string
		}{
			{"empty name", []domain.StructureForeignKey{{Origin: "", Name: "  ", Columns: []string{"a"}, RefTable: "t", RefColumns: []string{"a"}}}, "constraint_name_empty"},
			{"duplicate in the draft", []domain.StructureForeignKey{
				{Origin: "", Name: "fk_x", Columns: []string{"a"}, RefTable: "t", RefColumns: []string{"a"}},
				{Origin: "", Name: "fk_x", Columns: []string{"b"}, RefTable: "t", RefColumns: []string{"b"}},
			}, "constraint_name_exists"},
			{"missing column", []domain.StructureForeignKey{{Origin: "", Name: "fk_x", Columns: []string{"nope"}, RefTable: "t", RefColumns: []string{"a"}}}, "constraint_column_missing"},
			{"empty columns", []domain.StructureForeignKey{{Origin: "", Name: "fk_x", Columns: []string{}, RefTable: "t", RefColumns: []string{"a"}}}, "constraint_column_missing"},
			{"no referenced table", []domain.StructureForeignKey{{Origin: "", Name: "fk_x", Columns: []string{"a"}, RefTable: "", RefColumns: []string{"a"}}}, "reference_invalid"},
			{"cross schema", []domain.StructureForeignKey{{Origin: "", Name: "fk_x", Columns: []string{"a"}, RefTable: "other_db.t2", RefColumns: []string{"a"}}}, "reference_invalid"},
			{"count mismatch", []domain.StructureForeignKey{{Origin: "", Name: "fk_x", Columns: []string{"a"}, RefTable: "t", RefColumns: []string{}}}, "reference_invalid"},
			{"empty referenced column", []domain.StructureForeignKey{{Origin: "", Name: "fk_x", Columns: []string{"a"}, RefTable: "t", RefColumns: []string{" "}}}, "reference_invalid"},
			{"unsupported action", []domain.StructureForeignKey{{Origin: "", Name: "fk_x", Columns: []string{"a"}, RefTable: "t", RefColumns: []string{"a"}, OnDelete: "set default"}}, "action_invalid"},
		}
		for _, testCase := range cases {
			_, err := classifyFk(t, nil, testCase.draft, nil)
			if err == nil || reasonCodeOf(t, err) != testCase.want {
				t.Fatalf("%s: want %s, got %v", testCase.name, testCase.want, err)
			}
		}
	})

	t.Run("the nil draft edits nothing; the empty slice drops the grid", func(t *testing.T) {
		plan, err := classifyFk(t, current, nil, nil)
		if err != nil || !plan.empty() {
			t.Fatalf("nil is no edits, got %v %v", plan, err)
		}
		plan, err = classifyFk(t, current, []domain.StructureForeignKey{}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.drop) != 2 {
			t.Fatalf("the empty target set drops the grid, got %v", plan.drop)
		}
	})

	t.Run("the engine gate refuses a non-storing engine", func(t *testing.T) {
		conn := &Conn{}
		draft := []domain.StructureForeignKey{{Origin: "", Name: "fk_x", Columns: []string{"a"}, RefTable: "t", RefColumns: []string{"a"}}}
		_, err := conn.foreignKeyChanges(context.Background(), nil, "s", "t", "MyISAM", nil, []columnDefinition{{Name: "a"}}, draft, nil)
		if err == nil || reasonCodeOf(t, err) != "engine_unsupported" {
			t.Fatalf("MyISAM must refuse, got %v", err)
		}
	})
}
