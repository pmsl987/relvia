package mysql

import (
	"database/sql"
	"errors"
	"strings"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

// The plan's full-definition rendering is the safety property this
// file pins: a MODIFY naming only the edited fields would silently
// reset auto_increment, collation, and expression defaults — the
// classic ALTER footgun. These tests fail the moment a carry-over
// regresses.

func textPointer(text string) *string { return &text }

func sqlNullString(text string) sql.NullString {
	return sql.NullString{String: text, Valid: true}
}

func liveColumn(name, columnType string) columnDefinition {
	return columnDefinition{Name: name, Type: columnType}
}

func draftColumn(origin, name, columnType string, nullable bool) domain.StructureColumn {
	return domain.StructureColumn{Origin: origin, Name: name, Type: columnType, Nullable: nullable}
}

func TestRenderColumnDefinitionCarriesLiveAttributes(t *testing.T) {
	cases := []struct {
		name  string
		live  columnDefinition
		draft domain.StructureColumn
		want  string
	}{
		{
			name:  "auto_increment survives an unrelated edit",
			live:  columnDefinition{Name: "seq", Type: "int unsigned", Extra: "auto_increment"},
			draft: draftColumn("seq", "seq", "int unsigned", false),
			want:  "int unsigned NOT NULL AUTO_INCREMENT",
		},
		{
			name: "collation survives an unrelated edit",
			live: columnDefinition{Name: "label", Type: "varchar(50)",
				Charset: sqlNullString("utf8mb4"), Collation: sqlNullString("utf8mb4_general_ci")},
			draft: draftColumn("label", "label", "varchar(50)", true),
			want:  "varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NULL",
		},
		{
			name: "collation drops when the type leaves the string family",
			live: columnDefinition{Name: "label", Type: "varchar(50)",
				Charset: sqlNullString("utf8mb4"), Collation: sqlNullString("utf8mb4_general_ci")},
			draft: draftColumn("label", "label", "int", true),
			want:  "int NULL",
		},
		{
			name: "generated expression and storage survive an edit",
			live: columnDefinition{Name: "doubled", Type: "int", Extra: "STORED GENERATED",
				GenerationExpression: "(`a` * 2)"},
			draft: draftColumn("doubled", "doubled", "int", false),
			want:  "int GENERATED ALWAYS AS (`a` * 2) STORED NOT NULL",
		},
		{
			name:  "invisibility survives an unrelated edit",
			live:  columnDefinition{Name: "hidden", Type: "int", Extra: "INVISIBLE"},
			draft: draftColumn("hidden", "hidden", "int", false),
			want:  "int NOT NULL INVISIBLE",
		},
		{
			name: "on-update clause survives",
			live: columnDefinition{Name: "touched", Type: "datetime",
				Extra: "DEFAULT_GENERATED on update CURRENT_TIMESTAMP", Default: textPointer("CURRENT_TIMESTAMP")},
			draft: func() domain.StructureColumn {
				column := draftColumn("touched", "touched", "datetime", true)
				column.Default = textPointer("CURRENT_TIMESTAMP")
				return column
			}(),
			want: "datetime NULL DEFAULT CURRENT_TIMESTAMP on update CURRENT_TIMESTAMP",
		},
		{
			name: "unchanged literal default carries unquoted",
			live: columnDefinition{Name: "role", Type: "varchar(20)", Default: textPointer("user")},
			draft: func() domain.StructureColumn {
				column := draftColumn("role", "role", "varchar(20)", false)
				column.Default = textPointer("user")
				return column
			}(),
			want: "varchar(20) NOT NULL DEFAULT 'user'",
		},
		{
			name: "three states: none, NULL, empty string, literal, numeric, word",
			live: columnDefinition{Name: "c", Type: "varchar(20)"},
			draft: func() domain.StructureColumn {
				column := draftColumn("c", "c", "varchar(20)", true)
				column.Default = nil
				return column
			}(),
			want: "varchar(20) NULL",
		},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got := renderColumnDefinition(testCase.draft, &testCase.live, true)
			if got != testCase.want {
				t.Fatalf("render:\n got %q\nwant %q", got, testCase.want)
			}
		})
	}

	// The three-state spellings render one at a time against a live
	// column with no default. On a nullable column an explicit "NULL"
	// carries as no clause — the same default by the wire's rule.
	live := liveColumn("c", "varchar(20)")
	states := []struct {
		value *string
		want  string
	}{
		{nil, "varchar(20) NULL"},
		{textPointer("NULL"), "varchar(20) NULL"},
		{textPointer(""), "varchar(20) NULL DEFAULT ''"},
		{textPointer("ab"), "varchar(20) NULL DEFAULT 'ab'"},
		{textPointer("5"), "varchar(20) NULL DEFAULT 5"},
		{textPointer("CURRENT_TIMESTAMP"), "varchar(20) NULL DEFAULT CURRENT_TIMESTAMP"},
	}
	for _, state := range states {
		draft := draftColumn("c", "c", "varchar(20)", true)
		draft.Default = state.value
		got := renderColumnDefinition(draft, &live, true)
		if got != state.want {
			t.Fatalf("default %v:\n got %q\nwant %q", state.value, got, state.want)
		}
	}
}

func TestQuoteStringDialects(t *testing.T) {
	if got := quoteString(`C:\path`, true); got != `'C:\\path'` {
		t.Fatalf("backslash dialect: %q", got)
	}
	if got := quoteString(`C:\path`, false); got != `'C:\path'` {
		t.Fatalf("NO_BACKSLASH_ESCAPES dialect: %q", got)
	}
	if got := quoteString("it's", false); got != `'it''s'` {
		t.Fatalf("quote doubling: %q", got)
	}
}

func TestValidTypeText(t *testing.T) {
	valid := []string{
		"int", "int unsigned", "varchar(50)", "decimal(10,2)", "decimal(10)",
		"enum('a','b')", "enum('a''b')", "set('x','y')", "timestamp(6)",
		"VARchar ( 255 )",
	}
	for _, text := range valid {
		if !validTypeText(text) {
			t.Fatalf("%q must pass as a plain type word", text)
		}
	}
	invalid := []string{
		// A comma outside the parameter group is a second ALTER clause.
		"int, ADD COLUMN backdoor VARCHAR(99)",
		"int; DROP TABLE x",
		"int -- comment",
		"int/*c*/",
		"varchar((50))",
		"varchar(50",
		"'quoted'",
		"int`x`",
	}
	for _, text := range invalid {
		if validTypeText(text) {
			t.Fatalf("%q must be refused as type text", text)
		}
	}
}

func TestNormalizeTypeKeepsQuotedWhitespace(t *testing.T) {
	if normalizeTypeText("enum('a b','c')") == normalizeTypeText("enum('ab','c')") {
		t.Fatal("an edited enum value's inner space must not fold away")
	}
	if normalizeTypeText("VARCHAR ( 20 )") != normalizeTypeText("varchar(20)") {
		t.Fatal("spelling outside quoted values must still fold")
	}
	if normalizeTypeText("ENUM('A''B')") != normalizeTypeText("enum('a''b')") {
		t.Fatal("escaped quotes inside values must fold as units")
	}
}

func TestNarrowingClassifier(t *testing.T) {
	cases := []struct {
		name          string
		old, new      string
		wantNarrow    bool
		wantTrackable bool
	}{
		{"varchar widening", "varchar(50)", "varchar(80)", false, false},
		{"varchar narrowing", "varchar(50)", "varchar(30)", true, true},
		// The scale case is the silent one: strict mode rounds the extra
		// digits away without an error.
		{"decimal scale narrowing", "decimal(10,4)", "decimal(10,2)", true, false},
		{"decimal precision narrowing", "decimal(10,2)", "decimal(8,2)", true, false},
		{"decimal dropped scale", "decimal(10,2)", "decimal(10)", true, false},
		{"decimal widening", "decimal(8,2)", "decimal(10,4)", false, false},
		{"unsigned dropped", "int unsigned", "int", true, false},
		{"unsigned kept narrowing", "bigint unsigned", "int unsigned", true, false},
		{"integer widening", "int", "bigint", false, false},
		// Unproven moves grade as data loss: a non-strict server
		// truncates what a strict one rejects.
		{"cross family", "text", "varchar(50)", true, false},
		{"cross family numeric", "double", "float", true, false},
		{"time precision edit", "datetime(6)", "datetime", true, false},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			_, narrow, trackable := narrowing(testCase.old, testCase.new)
			if narrow != testCase.wantNarrow || trackable != testCase.wantTrackable {
				t.Fatalf("narrowing(%q, %q) = narrow=%v trackable=%v, want %v/%v",
					testCase.old, testCase.new, narrow, trackable,
					testCase.wantNarrow, testCase.wantTrackable)
			}
		})
	}
}

func TestPlanStatementsShapes(t *testing.T) {
	live := []columnDefinition{
		{Name: "id", Type: "int", Extra: "auto_increment"},
		{Name: "name", Type: "varchar(100)", Nullable: true},
	}
	draft := domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("id", "id", "int", false),
		{Name: "name", Origin: "name", Type: "varchar(120)", Nullable: true, Comment: "renamed comment"},
	}}

	steps, comment, err := structureSteps(live, draft, "")
	if err != nil {
		t.Fatal(err)
	}
	if comment != nil {
		t.Fatalf("untouched table comment must not plan a statement")
	}
	if len(steps) != 1 || steps[0].kind != domain.StructureKindModify {
		t.Fatalf("want one modify step, got %+v", steps)
	}

	// A rename with no other change is a CHANGE COLUMN, keeping data.
	renameDraft := domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("id", "id", "int", false),
		draftColumn("name", "title", "varchar(100)", true),
	}}
	steps, _, err = structureSteps(live, renameDraft, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 1 || steps[0].kind != domain.StructureKindRename {
		t.Fatalf("want one rename step, got %+v", steps)
	}

	// An unclaimed live column is a drop; a column-less draft drops
	// everything.
	dropSteps, _, err := structureSteps(live, domain.StructureDraft{}, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(dropSteps) != 2 || dropSteps[0].kind != domain.StructureKindDrop || dropSteps[1].kind != domain.StructureKindDrop {
		t.Fatalf("want two drops, got %+v", dropSteps)
	}
}

func TestSeatMoves(t *testing.T) {
	live := []columnDefinition{
		{Name: "a", Type: "int"},
		{Name: "b", Type: "int"},
		{Name: "c", Type: "int"},
	}
	echo := func(names ...string) domain.StructureDraft {
		draft := domain.StructureDraft{}
		for _, name := range names {
			draft.Columns = append(draft.Columns, draftColumn(name, name, "int", false))
		}
		return draft
	}

	// An unchanged order plans nothing.
	steps, _, err := structureSteps(live, echo("a", "b", "c"), "")
	if err != nil || len(steps) != 0 {
		t.Fatalf("unchanged echo: %v %+v", err, steps)
	}
	// Swapping the first two needs one statement: the longest sorted
	// subsequence (a, c) stays, b takes the FIRST seat.
	steps, _, err = structureSteps(live, echo("b", "a", "c"), "")
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 1 || steps[0].kind != domain.StructureKindModify ||
		steps[0].column != "b" || !steps[0].positionFirst {
		t.Fatalf("want one FIRST seat move over b, got %+v", steps)
	}
	// Moving b to the tail needs one statement: pulling c up after a
	// (the LIS view of the same intent — b is squeezed after it).
	steps, _, err = structureSteps(live, echo("a", "c", "b"), "")
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 1 || steps[0].column != "c" || steps[0].positionAfter != "a" {
		t.Fatalf("tail move: %+v", steps)
	}
	// Dropping the middle leaves its neighbor seated — no phantom move.
	steps, _, err = structureSteps(live, echo("a", "c"), "")
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 1 || steps[0].kind != domain.StructureKindDrop || steps[0].column != "b" {
		t.Fatalf("a drop closes ranks without moving neighbors: %+v", steps)
	}
	// An add between two live columns anchors after the row above it.
	midDraft := domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("a", "a", "int", false),
		{Name: "mid", Type: "int", Nullable: true},
		draftColumn("b", "b", "int", false),
		draftColumn("c", "c", "int", false),
	}}
	steps, _, err = structureSteps(live, midDraft, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 1 || steps[0].kind != domain.StructureKindAdd ||
		steps[0].positionAfter != "a" || steps[0].positionFirst {
		t.Fatalf("the add anchors after its draft predecessor: %+v", steps)
	}
	// A rename keeps its seat (a stays in the sorted subsequence);
	// the reseat statement rides the row that actually moved.
	renameDraft := domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("b", "b", "int", false),
		draftColumn("a", "x", "int", false),
		draftColumn("c", "c", "int", false),
	}}
	steps, _, err = structureSteps(live, renameDraft, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 2 || steps[0].column != "b" || !steps[0].positionFirst ||
		steps[1].kind != domain.StructureKindRename ||
		steps[1].positionFirst || steps[1].positionAfter != "" {
		t.Fatalf("the rename keeps its seat, the moved row carries it: %+v", steps)
	}
}

func TestPlanConflicts(t *testing.T) {
	live := []columnDefinition{
		{Name: "a", Type: "int"},
		{Name: "b", Type: "int"},
		{Name: "gen", Type: "int", Extra: "VIRTUAL GENERATED", GenerationExpression: "(`a` + 1)"},
	}
	// planConflictOf runs the full plan path's checks that need no
	// server: step building plus the name-evolution simulation.
	planConflictOf := func(draft domain.StructureDraft) error {
		steps, _, err := structureSteps(live, draft, "")
		if err != nil {
			return err
		}
		return simulateNameEvolution(steps, live)
	}

	if err := planConflictOf(domain.StructureDraft{Columns: []domain.StructureColumn{
		{Name: "x", Origin: "missing", Type: "int"},
	}}); !isCode(err, domain.ErrCodeStructurePlanConflict) {
		t.Fatalf("vanished origin must conflict, got %v", err)
	}
	// Generated columns edit like any other: the renderer carries the
	// expression, the bill reviews it.
	edited, _, err := structureSteps(live, domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("a", "a", "int", false),
		draftColumn("b", "b", "int", false),
		{Name: "gen", Origin: "gen", Type: "int", Comment: "touched"},
	}}, "")
	if err != nil || len(edited) != 1 || edited[0].kind != domain.StructureKindModify {
		t.Fatalf("a generated column edit must plan one modify, got %v %+v", err, edited)
	}
	// An unchanged echo of a generated column claims it — the table
	// stays editable around it and nothing plans a drop.
	echoDraft := domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("a", "a", "int", false),
		draftColumn("b", "b", "int", false),
		draftColumn("gen", "gen", "int", false),
	}}
	steps, _, err := structureSteps(live, echoDraft, "")
	if err != nil {
		t.Fatalf("an unchanged generated echo must plan cleanly, got %v", err)
	}
	if len(steps) != 0 {
		t.Fatalf("an unchanged echo must plan nothing, got %+v", steps)
	}
	// A draft that omits the generated column drops it like any other.
	dropped, _, dropErr := structureSteps(live, domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("a", "a", "int", false),
		draftColumn("b", "b", "int", false),
	}}, "")
	if dropErr != nil {
		t.Fatal(dropErr)
	}
	if len(dropped) != 1 || dropped[0].kind != domain.StructureKindDrop || dropped[0].column != "gen" {
		t.Fatalf("omitting the generated column must drop it: %+v", dropped)
	}
	// A type text carrying a clause separator refuses at the door.
	if err := planConflictOf(domain.StructureDraft{Columns: []domain.StructureColumn{
		{Name: "x", Origin: "a", Type: "int, ADD COLUMN backdoor VARCHAR(99)"},
	}}); !isCode(err, domain.ErrCodeStructurePlanConflict) {
		t.Fatalf("a type text with a clause separator must conflict, got %v", err)
	}
	// Renaming onto a live name collides.
	if err := planConflictOf(domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("a", "b", "int", false),
		draftColumn("b", "b", "int", false),
	}}); !isCode(err, domain.ErrCodeStructurePlanConflict) {
		t.Fatalf("rename onto a live name must conflict, got %v", err)
	}
	// An add of a live name collides before the drop reaches it.
	if err := planConflictOf(domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("a", "a", "int", false),
		{Name: "b", Type: "int", Nullable: true},
	}}); !isCode(err, domain.ErrCodeStructurePlanConflict) {
		t.Fatalf("add onto a not-yet-dropped name must conflict, got %v", err)
	}
	// A new column with no type is refused.
	if err := planConflictOf(domain.StructureDraft{Columns: []domain.StructureColumn{
		{Name: "fresh"},
	}}); !isCode(err, domain.ErrCodeStructurePlanConflict) {
		t.Fatalf("typeless new column must conflict, got %v", err)
	}
}

func isCode(err error, code string) bool {
	var wireErr *domain.Error
	if !errors.As(err, &wireErr) {
		return false
	}
	return wireErr.Code == code
}

func TestChangedFieldsThreeStateDefaults(t *testing.T) {
	live := columnDefinition{Name: "c", Type: "varchar(20)", Nullable: true}

	// On a nullable column, no clause and an explicit "NULL" are the
	// same default — servers report both spellings, and a phantom
	// "default changed" on every 8.0 table would follow without this.
	noClause := draftColumn("c", "c", "varchar(20)", true)
	explicitNull := noClause
	explicitNull.Default = textPointer("NULL")
	if changedFields(&live, explicitNull).defaultClause {
		t.Fatal("nil and \"NULL\" must compare equal on a nullable column")
	}
	if !changedFields(&live, noClause).none() {
		t.Fatal("unchanged draft row must report no fields")
	}

	// Type spelling folds: case and inner whitespace do not count.
	reSpelled := draftColumn("c", "c", "VARCHAR ( 20 )", true)
	if changedFields(&live, reSpelled).typ {
		t.Fatal("type spelling differences must not count as changes")
	}
}

func TestStepTiers(t *testing.T) {
	cases := []struct {
		name     string
		kind     string
		live     *columnDefinition
		draft    domain.StructureColumn
		wantTier string
		precheck string // "" = none expected
	}{
		{"comment only", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "int"},
			draftColumn("c", "c", "int", false),
			domain.StructureTierInstant, ""},
		{"rename only", domain.StructureKindRename,
			&columnDefinition{Name: "c", Type: "int"},
			draftColumn("c", "d", "int", false),
			domain.StructureTierInstant, ""},
		{"type reword", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "varchar(50)"},
			draftColumn("c", "c", "varchar(80)", true),
			domain.StructureTierRebuild, ""},
		{"varchar narrowing", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "varchar(50)"},
			draftColumn("c", "c", "varchar(30)", true),
			domain.StructureTierDataLoss, "rows_over_length"},
		{"int narrowing", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "bigint"},
			draftColumn("c", "c", "int", false),
			domain.StructureTierDataLoss, ""},
		{"enum reword", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "enum('a','b')"},
			draftColumn("c", "c", "enum('a')", true),
			domain.StructureTierDataLoss, ""},
		{"decimal precision narrowing", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "decimal(10,2)"},
			draftColumn("c", "c", "decimal(8,2)", true),
			domain.StructureTierDataLoss, ""},
		{"null widening", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "int"},
			draftColumn("c", "c", "int", true),
			domain.StructureTierRebuild, ""},
		{"null tightening", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "int", Nullable: true},
			draftColumn("c", "c", "int", false),
			domain.StructureTierDataLoss, "null_rows"},
		{"drop", domain.StructureKindDrop, &columnDefinition{Name: "c", Type: "int"},
			domain.StructureColumn{Name: "c"},
			domain.StructureTierDataLoss, ""},
		{"add nullable", domain.StructureKindAdd, nil,
			domain.StructureColumn{Name: "n", Type: "varchar(10)", Nullable: true},
			domain.StructureTierInstant, ""},
		{"add required", domain.StructureKindAdd, nil,
			domain.StructureColumn{Name: "n", Type: "varchar(10)"},
			domain.StructureTierDataLoss, ""},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			specs, tier := stepTier(structureStep{
				kind: testCase.kind, column: testCase.draft.Name,
				live: testCase.live, draft: testCase.draft,
			})
			if tier != testCase.wantTier {
				t.Fatalf("tier = %q, want %q", tier, testCase.wantTier)
			}
			if testCase.precheck == "" {
				if len(specs) != 0 {
					t.Fatalf("no precheck expected, got %+v", specs)
				}
				return
			}
			if len(specs) != 1 || specs[0].kind != testCase.precheck {
				t.Fatalf("precheck %+v, want one %q", specs, testCase.precheck)
			}
		})
	}

	// A narrowing and a NOT NULL tightening on one statement grade to
	// data loss with both counts.
	live := &columnDefinition{Name: "c", Type: "varchar(50)", Nullable: true}
	draft := draftColumn("c", "c", "varchar(30)", false)
	specs, tier := stepTier(structureStep{kind: domain.StructureKindModify, live: live, draft: draft})
	if tier != domain.StructureTierDataLoss || len(specs) != 2 {
		t.Fatalf("compound data loss: tier=%q specs=%+v", tier, specs)
	}

	// A pure seat move: same definition, new seat — the server
	// reorders by rebuilding.
	specs, tier = stepTier(structureStep{
		kind: domain.StructureKindModify, live: &columnDefinition{Name: "c", Type: "int"},
		draft: draftColumn("c", "c", "int", false), positionAfter: "b",
	})
	if tier != domain.StructureTierRebuild || len(specs) != 0 {
		t.Fatalf("seat move tier: %q %+v", tier, specs)
	}
}

func TestStatementOrderAndWorstTier(t *testing.T) {
	live := []columnDefinition{
		{Name: "keep", Type: "int"},
		{Name: "edit", Type: "int"},
		{Name: "gone", Type: "int"},
	}
	draft := domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("keep", "keep", "int", false),
		draftColumn("edit", "edit", "bigint", false),
		{Name: "fresh", Type: "int", Nullable: true},
	}}
	steps, _, err := structureSteps(live, draft, "")
	if err != nil {
		t.Fatal(err)
	}
	// modify first, then add, then drop
	want := []string{domain.StructureKindModify, domain.StructureKindAdd, domain.StructureKindDrop}
	for index, kind := range want {
		if steps[index].kind != kind {
			t.Fatalf("step %d = %s, want %s (%+v)", index, steps[index].kind, kind, steps)
		}
	}

	statements := []domain.StructureStatement{
		{Tier: domain.StructureTierInstant},
		{Tier: domain.StructureTierDataLoss},
		{Tier: domain.StructureTierRebuild},
	}
	if worst := worstTier(statements); worst != domain.StructureTierDataLoss {
		t.Fatalf("worst = %q", worst)
	}
}

func TestRenderEscapesIdentifiersAndLiterals(t *testing.T) {
	definition := renderColumnDefinition(
		domain.StructureColumn{Name: "n", Type: "varchar(10)", Comment: "it's a comment"},
		nil, true,
	)
	if !strings.Contains(definition, "COMMENT 'it''s a comment'") {
		t.Fatalf("comment literal must double its quotes: %q", definition)
	}
}
