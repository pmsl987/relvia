package mysql

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

// The plan's full-definition rendering is the safety property this
// file pins: a MODIFY naming only the edited fields would silently
// reset auto_increment, collation, and expression defaults — the
// classic ALTER pitfall. These tests fail the moment a carry-over
// regresses.

func textPointer(text string) *string { return &text }

func sqlNullString(text string) sql.NullString {
	return sql.NullString{String: text, Valid: true}
}

func currentColumn(name, columnType string) columnDefinition {
	return columnDefinition{Name: name, Type: columnType}
}

func draftColumn(origin, name, columnType string, nullable bool) domain.StructureColumn {
	return domain.StructureColumn{Origin: origin, Name: name, Type: columnType, Nullable: nullable}
}

// structureStepsOf runs the planner's step builder under the default
// quoting dialect — the case every expectation below was written for.
func structureStepsOf(current []columnDefinition, draft domain.StructureDraft) ([]structureStep, error) {
	return structureSteps(current, draft, true)
}

func TestPrimaryKeyChange(t *testing.T) {
	current := []columnDefinition{
		{Name: "id", Type: "int", Extra: "auto_increment"},
		{Name: "label", Type: "varchar(50)"},
	}
	plainID := columnDefinition{Name: "id", Type: "int"}
	plainLive := []columnDefinition{plainID, {Name: "label", Type: "varchar(50)"}}
	// A composite key whose auto_increment member leads it.
	autoComposite := []columnDefinition{
		{Name: "id", Type: "int", Extra: "auto_increment"},
		{Name: "a", Type: "int"},
		{Name: "b", Type: "int"},
	}

	cases := []struct {
		name      string
		current   []columnDefinition
		currentPK []string
		draft     domain.StructureDraft
		want      pkPlan
		errCode   string
	}{
		{
			name:      "no key, none claimed",
			current:   current,
			currentPK: nil,
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "id", Name: "id", Type: "int"},
			}},
		},
		{
			name:      "key kept by the same column",
			current:   current,
			currentPK: []string{"id"},
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "id", Name: "id", Type: "int", Primary: true},
			}},
			want: pkPlan{members: []string{"id"}},
		},
		{
			name:      "key kept through a rename",
			current:   current,
			currentPK: []string{"id"},
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "id", Name: "oid", Type: "int", Primary: true},
			}},
			want: pkPlan{members: []string{"oid"}},
		},
		{
			name:      "key removed",
			current:   plainLive,
			currentPK: []string{"id"},
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "id", Name: "id", Type: "int"},
			}},
			want: pkPlan{drop: true},
		},
		{
			name:      "key moved to another column",
			current:   plainLive,
			currentPK: []string{"id"},
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "id", Name: "id", Type: "int"},
				{Origin: "label", Name: "label", Type: "varchar(50)", Primary: true},
			}},
			want: pkPlan{drop: true, add: []string{"label"}, members: []string{"label"}},
		},
		{
			name:      "key removed while its auto_increment column stays",
			current:   current,
			currentPK: []string{"id"},
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "id", Name: "id", Type: "int"},
			}},
			errCode: "pk_auto_increment",
		},
		{
			name:      "a staged-off attribute leaves with the membership",
			current:   current,
			currentPK: []string{"id"},
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "id", Name: "id", Type: "int", AutoIncrement: "off"},
			}},
			want: pkPlan{drop: true},
		},
		{
			name:      "a staged-on attribute still refuses the membership loss",
			current:   current,
			currentPK: []string{"id"},
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "id", Name: "id", Type: "int", AutoIncrement: "on"},
			}},
			errCode: "pk_auto_increment",
		},
		{
			name:      "the explicit member order carries",
			current:   autoComposite,
			currentPK: []string{"id", "a"},
			draft: domain.StructureDraft{
				Columns: []domain.StructureColumn{
					{Origin: "id", Name: "id", Type: "int", Primary: true},
					{Origin: "a", Name: "a", Type: "int", Primary: true},
				},
				PrimaryColumns: []string{"a", "id"},
			},
			want: pkPlan{drop: true, add: []string{"a", "id"}, members: []string{"a", "id"}},
		},
		{
			name:      "a partial explicit list falls back to the draft order",
			current:   autoComposite,
			currentPK: []string{"id", "a"},
			draft: domain.StructureDraft{
				Columns: []domain.StructureColumn{
					{Origin: "id", Name: "id", Type: "int", Primary: true},
					{Origin: "a", Name: "a", Type: "int", Primary: true},
					{Origin: "b", Name: "b", Type: "int", Primary: true},
				},
				PrimaryColumns: []string{"b"},
			},
			want: pkPlan{drop: true, add: []string{"id", "a", "b"}, members: []string{"id", "a", "b"}},
		},
		{
			name:      "key column dropping removes the key with it",
			current:   plainLive,
			currentPK: []string{"id"},
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "label", Name: "label", Type: "varchar(50)"},
			}},
		},
		{
			name:      "key added onto a current column",
			current:   current,
			currentPK: nil,
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "label", Name: "label", Type: "varchar(50)", Primary: true},
			}},
			want: pkPlan{add: []string{"label"}, members: []string{"label"}},
		},
		{
			name:      "key added onto a new column under its final name",
			current:   current,
			currentPK: nil,
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "id", Name: "id", Type: "int"},
				{Name: "sku", Type: "varchar(20)", Primary: true},
			}},
			want: pkPlan{add: []string{"sku"}, members: []string{"sku"}},
		},
		{
			name:      "composite key kept whole",
			current:   autoComposite,
			currentPK: []string{"a", "b"},
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "a", Name: "a", Type: "int", Primary: true},
				{Origin: "b", Name: "b", Type: "int", Primary: true},
			}},
			want: pkPlan{members: []string{"a", "b"}},
		},
		{
			name:      "composite key kept through renames",
			current:   autoComposite,
			currentPK: []string{"a", "b"},
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "a", Name: "x", Type: "int", Primary: true},
				{Origin: "b", Name: "y", Type: "int", Primary: true},
			}},
			want: pkPlan{members: []string{"x", "y"}},
		},
		{
			name:      "composite key shrinks when a member column drops",
			current:   autoComposite,
			currentPK: []string{"a", "b"},
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "b", Name: "b", Type: "int", Primary: true},
			}},
			want: pkPlan{members: []string{"b"}},
		},
		{
			name:      "composite key member revoked",
			current:   autoComposite,
			currentPK: []string{"a", "b"},
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "a", Name: "a", Type: "int", Primary: true},
				{Origin: "b", Name: "b", Type: "int"},
			}},
			want: pkPlan{drop: true, add: []string{"a"}, members: []string{"a"}},
		},
		{
			name:      "composite key widened by a member claim",
			current:   autoComposite,
			currentPK: []string{"a", "b"},
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "a", Name: "a", Type: "int", Primary: true},
				{Origin: "b", Name: "b", Type: "int", Primary: true},
				{Origin: "id", Name: "id", Type: "int", Primary: true},
			}},
			want: pkPlan{drop: true, add: []string{"a", "b", "id"}, members: []string{"a", "b", "id"}},
		},
		{
			name:      "member order is the draft order",
			current:   autoComposite,
			currentPK: []string{"a", "b"},
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "b", Name: "b", Type: "int", Primary: true},
				{Origin: "a", Name: "a", Type: "int", Primary: true},
			}},
			want: pkPlan{drop: true, add: []string{"b", "a"}, members: []string{"b", "a"}},
		},
		{
			name:      "auto_increment member keeps its membership through the rekey",
			current:   current,
			currentPK: []string{"id"},
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "id", Name: "id", Type: "int", Primary: true},
				{Origin: "label", Name: "label", Type: "varchar(50)", Primary: true},
			}},
			want: pkPlan{drop: true, add: []string{"id", "label"}, members: []string{"id", "label"}},
		},
		{
			name:      "auto_increment member dropping lets the key change in the same ALTER",
			current:   autoComposite,
			currentPK: []string{"id", "a"},
			draft: domain.StructureDraft{Columns: []domain.StructureColumn{
				{Origin: "a", Name: "a", Type: "int"},
				{Origin: "b", Name: "b", Type: "int", Primary: true},
			}},
			want: pkPlan{drop: true, add: []string{"b"}, members: []string{"b"}},
		},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got, err := primaryKeyChange(testCase.current, testCase.currentPK, testCase.draft)
			if testCase.errCode != "" {
				var coded *domain.Error
				if !errors.As(err, &coded) || coded.Params["reason_code"] != testCase.errCode {
					t.Fatalf("want conflict %s, got %+v err=%v", testCase.errCode, got, err)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if !reflect.DeepEqual(got, testCase.want) {
				t.Fatalf("plan:\n got %+v\nwant %+v", got, testCase.want)
			}
		})
	}
}

func TestRenderColumnDefinitionCarriesLiveAttributes(t *testing.T) {
	cases := []struct {
		name    string
		current columnDefinition
		draft   domain.StructureColumn
		want    string
	}{
		{
			name:    "auto_increment survives an unrelated edit",
			current: columnDefinition{Name: "seq", Type: "int unsigned", Extra: "auto_increment"},
			draft:   draftColumn("seq", "seq", "int unsigned", false),
			want:    "int unsigned NOT NULL AUTO_INCREMENT",
		},
		{
			name: "collation survives an unrelated edit",
			current: columnDefinition{Name: "label", Type: "varchar(50)",
				Charset: sqlNullString("utf8mb4"), Collation: sqlNullString("utf8mb4_general_ci")},
			draft: draftColumn("label", "label", "varchar(50)", true),
			want:  "varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NULL",
		},
		{
			name: "collation drops when the type leaves the string family",
			current: columnDefinition{Name: "label", Type: "varchar(50)",
				Charset: sqlNullString("utf8mb4"), Collation: sqlNullString("utf8mb4_general_ci")},
			draft: draftColumn("label", "label", "int", true),
			want:  "int NULL",
		},
		{
			name: "generated expression and storage survive an edit",
			current: columnDefinition{Name: "doubled", Type: "int", Extra: "STORED GENERATED",
				GenerationExpression: "(`a` * 2)"},
			draft: draftColumn("doubled", "doubled", "int", false),
			want:  "int GENERATED ALWAYS AS (`a` * 2) STORED NOT NULL",
		},
		{
			name:    "invisibility survives an unrelated edit",
			current: columnDefinition{Name: "hidden", Type: "int", Extra: "INVISIBLE"},
			draft:   draftColumn("hidden", "hidden", "int", false),
			want:    "int NOT NULL INVISIBLE",
		},
		{
			name: "on-update clause survives",
			current: columnDefinition{Name: "touched", Type: "datetime",
				Extra: "DEFAULT_GENERATED on update CURRENT_TIMESTAMP", Default: textPointer("CURRENT_TIMESTAMP")},
			draft: func() domain.StructureColumn {
				column := draftColumn("touched", "touched", "datetime", true)
				column.Default = textPointer("CURRENT_TIMESTAMP")
				return column
			}(),
			want: "datetime NULL DEFAULT CURRENT_TIMESTAMP on update CURRENT_TIMESTAMP",
		},
		{
			name: "on-update staged none drops the clause",
			current: columnDefinition{Name: "touched", Type: "datetime",
				Extra: "DEFAULT_GENERATED on update CURRENT_TIMESTAMP", Default: textPointer("CURRENT_TIMESTAMP")},
			draft: func() domain.StructureColumn {
				column := draftColumn("touched", "touched", "datetime", true)
				column.Default = textPointer("CURRENT_TIMESTAMP")
				column.OnUpdate = "none"
				return column
			}(),
			want: "datetime NULL DEFAULT CURRENT_TIMESTAMP",
		},
		{
			name:    "on-update staged expression renders verbatim",
			current: columnDefinition{Name: "touched", Type: "datetime"},
			draft:   domain.StructureColumn{Origin: "touched", Name: "touched", Type: "datetime", Nullable: true, OnUpdate: "CURRENT_TIMESTAMP"},
			want:    "datetime NULL ON UPDATE CURRENT_TIMESTAMP",
		},
		{
			name:    "unchanged literal default carries unquoted",
			current: columnDefinition{Name: "role", Type: "varchar(20)", Default: textPointer("user")},
			draft: func() domain.StructureColumn {
				column := draftColumn("role", "role", "varchar(20)", false)
				column.Default = textPointer("user")
				return column
			}(),
			want: "varchar(20) NOT NULL DEFAULT 'user'",
		},
		{
			name:    "a primary-key column renders NOT NULL",
			current: columnDefinition{Name: "sku", Type: "varchar(20)", Nullable: true},
			draft: domain.StructureColumn{
				Origin: "sku", Name: "sku", Type: "varchar(20)", Nullable: true, Primary: true,
			},
			want: "varchar(20) NOT NULL",
		},
		{
			name:    "three states: none, NULL, empty string, literal, numeric, word",
			current: columnDefinition{Name: "c", Type: "varchar(20)"},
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
			got := renderColumnDefinition(testCase.draft, &testCase.current, true)
			if got != testCase.want {
				t.Fatalf("render:\n got %q\nwant %q", got, testCase.want)
			}
		})
	}

	// The three-state spellings render one at a time against a current
	// column with no default. On a nullable column an explicit "NULL"
	// carries as no clause — the same default by the wire's rule.
	current := currentColumn("c", "varchar(20)")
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
		got := renderColumnDefinition(draft, &current, true)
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

func TestTypeModifiersInvalid(t *testing.T) {
	valid := []string{
		"int unsigned", "BIGINT UNSIGNED ZEROFILL", "int", "varchar(50)",
		"decimal(10,2) unsigned", "enum('a','b')", "double precision unsigned",
		"enum('a\\'b')",
	}
	for _, text := range valid {
		if typeModifiersInvalid(text, true) {
			t.Fatalf("%q must pass the modifier check", text)
		}
	}
	invalid := []string{
		"varchar(50) unsigned", "text zerofill", "VARCHAR(500) UNSIGNED",
		"datetime unsigned", "char unsigned",
	}
	for _, text := range invalid {
		if !typeModifiersInvalid(text, true) {
			t.Fatalf("%q must be refused: the modifiers are numeric-only", text)
		}
	}
}

func TestValidTypeText(t *testing.T) {
	valid := []string{
		"int", "int unsigned", "varchar(50)", "decimal(10,2)", "decimal(10)",
		"enum('a','b')", "enum('a''b')", "set('x','y')", "timestamp(6)",
		"VARchar ( 255 )",
		// \' escapes the quote under the default dialect: the value is
		// one member spelling a'b, the scan must not desync on it.
		"enum('a\\'b')",
	}
	for _, text := range valid {
		if !validTypeText(text, true) {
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
		// The desynced reading let this through: the server parses \' as
		// an escaped quote, the literal swallows the comma, and b' ends
		// up outside any string — a must-refuse render the gate now
		// catches as a letter outside the quoted value.
		"enum('a\\','b')",
	}
	for _, text := range invalid {
		if validTypeText(text, true) {
			t.Fatalf("%q must be refused as type text", text)
		}
	}
	// NO_BACKSLASH_ESCAPES reads \' as two bare chars: the escaped-quote
	// spelling is broken there and the doubled spelling still holds.
	if validTypeText(`enum('a\'b')`, false) {
		t.Fatal("a backslash-escaped quote is not an escape under NO_BACKSLASH_ESCAPES")
	}
	if !validTypeText(`enum('a''b')`, false) {
		t.Fatal("a doubled quote stays a value escape under NO_BACKSLASH_ESCAPES")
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
	// \' folds as an escape unit: the quote scan must not close on it
	// and fold away a space that lives inside the value.
	if !strings.Contains(normalizeTypeText(`enum('a\ b')`), " ") {
		t.Fatal("the space inside the value must survive the escape-aware quote scan")
	}
}

// The column attributes that render verbatim into the clause list gate
// like the table options: a bare word for charset/collation, and the
// on-update clause's single server word.
func TestStructureStepsValueGates(t *testing.T) {
	current := []columnDefinition{currentColumn("c", "varchar(50)")}
	mkDraft := func(edit func(*domain.StructureColumn)) domain.StructureDraft {
		row := draftColumn("c", "c", "varchar(50)", true)
		edit(&row)
		return domain.StructureDraft{Columns: []domain.StructureColumn{row}}
	}

	for field, draft := range map[string]domain.StructureDraft{
		"charset":   mkDraft(func(row *domain.StructureColumn) { row.Charset = "utf8mb4, DROP COLUMN c" }),
		"collation": mkDraft(func(row *domain.StructureColumn) { row.Collation = "utf8mb4_bin'; " }),
		"on_update": mkDraft(func(row *domain.StructureColumn) { row.OnUpdate = "CURRENT_TIMESTAMP, ADD COLUMN backdoor INT" }),
	} {
		_, err := structureStepsOf(current, draft)
		if err == nil || reasonCodeOf(t, err) != domain.StructureReasonValueInvalid {
			t.Fatalf("%s with a clause separator must refuse with value_invalid, got %v", field, err)
		}
	}

	// The on-update whitelist: the spelled word and its precision form
	// pass, everything else refuses.
	good := mkDraft(func(row *domain.StructureColumn) { row.OnUpdate = "CURRENT_TIMESTAMP(3)" })
	if _, err := structureStepsOf(current, good); err != nil {
		t.Fatalf("CURRENT_TIMESTAMP(3) must pass the whitelist: %v", err)
	}
	lower := mkDraft(func(row *domain.StructureColumn) { row.OnUpdate = "current_timestamp" })
	if _, err := structureStepsOf(current, lower); err != nil {
		t.Fatalf("the lowercase spelling must pass: %v", err)
	}
	for _, word := range []string{"NOW()", "CURRENT_TIMESTAMP( )", "CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(3)"} {
		draft := mkDraft(func(row *domain.StructureColumn) { row.OnUpdate = word })
		if _, err := structureStepsOf(current, draft); err == nil ||
			reasonCodeOf(t, err) != domain.StructureReasonValueInvalid {
			t.Fatalf("on-update %q must refuse with value_invalid, got %v", word, err)
		}
	}
}

func TestValidExpressionText(t *testing.T) {
	valid := []string{
		"`total` >= 0",
		"(a AND b) OR (c <> 'x')",
		"a = ')'",            // the paren hides inside the literal
		"`a)b` > 0",          // the paren hides inside the identifier
		"name <> 'it''s())'", // doubled quotes stay literal
		`name <> 'it\'s()'`,  // the escaped quote stays literal (default dialect)
	}
	for _, text := range valid {
		if !validExpressionText(text, true) {
			t.Fatalf("%q must pass the expression gate", text)
		}
	}
	invalid := []string{
		// An early close splices the tail into the clause list.
		"a > 0) , DROP COLUMN x",
		"a > (0",
		// The comment markers eat the closing parenthesis and beyond.
		"a > 0 -- ",
		"a > 0 # tail",
		"a /* c */ > 0",
		// The unclosed pieces render as broken or swallowed clauses.
		"a > '0",
		"a > `x",
	}
	for _, text := range invalid {
		if validExpressionText(text, true) {
			t.Fatalf("%q must be refused by the expression gate", text)
		}
	}
	// NO_BACKSLASH_ESCAPES reads \' as two bare chars: the quote closes
	// there and the trailing parens land outside the literal.
	if validExpressionText(`name <> 'it\'s()'`, false) {
		t.Fatal("the escaped-quote spelling is broken under NO_BACKSLASH_ESCAPES")
	}
}

func TestNarrowingClassifier(t *testing.T) {
	cases := []struct {
		name       string
		old, new   string
		wantNarrow bool
	}{
		{"varchar widening", "varchar(50)", "varchar(80)", false},
		{"varchar narrowing", "varchar(50)", "varchar(30)", true},
		// The scale case is the silent one: strict mode rounds the extra
		// digits away without an error.
		{"decimal scale narrowing", "decimal(10,4)", "decimal(10,2)", true},
		{"decimal precision narrowing", "decimal(10,2)", "decimal(8,2)", true},
		{"decimal dropped scale", "decimal(10,2)", "decimal(10)", true},
		{"decimal widening", "decimal(8,2)", "decimal(10,4)", false},
		{"unsigned dropped", "int unsigned", "int", true},
		{"unsigned kept narrowing", "bigint unsigned", "int unsigned", true},
		{"integer widening", "int", "bigint", false},
		// Appending members keeps every stored member reference (an
		// enum's index, a set's bit) pointing where it did; any other
		// edit redefines them.
		{"enum append", "enum('a','b')", "enum('a','b','c')", false},
		{"set append", "set('x','y')", "set('x','y','z')", false},
		{"enum removal", "enum('a','b')", "enum('a')", true},
		{"enum reorder", "enum('a','b')", "enum('b','a')", true},
		{"enum reword before append", "enum('a','b')", "enum('a','x','c')", true},
		{"enum escaped member append", `enum('a\'b')`, `enum('a\'b','c')`, false},
		// Unproven moves grade as data loss: a non-strict server
		// truncates what a strict one rejects.
		{"cross family", "text", "varchar(50)", true},
		{"cross family numeric", "double", "float", true},
		{"time precision edit", "datetime(6)", "datetime", true},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if narrow := narrowing(testCase.old, testCase.new, true); narrow != testCase.wantNarrow {
				t.Fatalf("narrowing(%q, %q) = %v, want %v",
					testCase.old, testCase.new, narrow, testCase.wantNarrow)
			}
		})
	}
}

func TestPlanStatementsShapes(t *testing.T) {
	current := []columnDefinition{
		{Name: "id", Type: "int", Extra: "auto_increment"},
		{Name: "name", Type: "varchar(100)", Nullable: true},
	}
	draft := domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("id", "id", "int", false),
		{Name: "name", Origin: "name", Type: "varchar(120)", Nullable: true, Comment: "renamed comment"},
	}}

	steps, err := structureStepsOf(current, draft)
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 1 || steps[0].kind != domain.StructureKindModify {
		t.Fatalf("want one modify step, got %+v", steps)
	}

	// A rename with no other change is a CHANGE COLUMN, keeping data.
	renameDraft := domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("id", "id", "int", false),
		draftColumn("name", "title", "varchar(100)", true),
	}}
	steps, err = structureStepsOf(current, renameDraft)
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 1 || steps[0].kind != domain.StructureKindRename {
		t.Fatalf("want one rename step, got %+v", steps)
	}

	// An unclaimed current column is a drop; a column-less draft drops
	// everything.
	dropSteps, err := structureStepsOf(current, domain.StructureDraft{})
	if err != nil {
		t.Fatal(err)
	}
	if len(dropSteps) != 2 || dropSteps[0].kind != domain.StructureKindDrop || dropSteps[1].kind != domain.StructureKindDrop {
		t.Fatalf("want two drops, got %+v", dropSteps)
	}
}

func TestSlotMoves(t *testing.T) {
	current := []columnDefinition{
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
	steps, err := structureStepsOf(current, echo("a", "b", "c"))
	if err != nil || len(steps) != 0 {
		t.Fatalf("unchanged echo: %v %+v", err, steps)
	}
	// Swapping the first two needs one statement: the longest sorted
	// subsequence (a, c) stays, b moves to FIRST.
	steps, err = structureStepsOf(current, echo("b", "a", "c"))
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 1 || steps[0].kind != domain.StructureKindModify ||
		steps[0].column != "b" || !steps[0].positionFirst {
		t.Fatalf("want one FIRST position move over b, got %+v", steps)
	}
	// Moving b to the tail needs one statement: pulling c up after a
	// (the LIS view of the same intent — b is squeezed after it).
	steps, err = structureStepsOf(current, echo("a", "c", "b"))
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 1 || steps[0].column != "c" || steps[0].positionAfter != "a" {
		t.Fatalf("tail move: %+v", steps)
	}
	// Dropping the middle leaves its neighbor in place — no phantom move.
	steps, err = structureStepsOf(current, echo("a", "c"))
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 1 || steps[0].kind != domain.StructureKindDrop || steps[0].column != "b" {
		t.Fatalf("a drop closes ranks without moving neighbors: %+v", steps)
	}
	// An add between two current columns anchors after the row above it.
	midDraft := domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("a", "a", "int", false),
		{Name: "mid", Type: "int", Nullable: true},
		draftColumn("b", "b", "int", false),
		draftColumn("c", "c", "int", false),
	}}
	steps, err = structureStepsOf(current, midDraft)
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 1 || steps[0].kind != domain.StructureKindAdd ||
		steps[0].positionAfter != "a" || steps[0].positionFirst {
		t.Fatalf("the add anchors after its draft predecessor: %+v", steps)
	}
	// A rename keeps its position (a stays in the sorted subsequence);
	// the repositioning statement attaches to the row that actually
	// moved.
	renameDraft := domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("b", "b", "int", false),
		draftColumn("a", "x", "int", false),
		draftColumn("c", "c", "int", false),
	}}
	steps, err = structureStepsOf(current, renameDraft)
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 2 || steps[0].column != "b" || !steps[0].positionFirst ||
		steps[1].kind != domain.StructureKindRename ||
		steps[1].positionFirst || steps[1].positionAfter != "" {
		t.Fatalf("the rename keeps its position, the moved row carries it: %+v", steps)
	}
}

func TestPlanConflicts(t *testing.T) {
	current := []columnDefinition{
		{Name: "a", Type: "int"},
		{Name: "b", Type: "int"},
		{Name: "gen", Type: "int", Extra: "VIRTUAL GENERATED", GenerationExpression: "(`a` + 1)"},
	}
	// planConflictOf runs the full plan path's checks that need no
	// server: step building plus the name-evolution simulation.
	planConflictOf := func(draft domain.StructureDraft) error {
		steps, err := structureStepsOf(current, draft)
		if err != nil {
			return err
		}
		return simulateNameEvolution(steps, current)
	}

	if err := planConflictOf(domain.StructureDraft{Columns: []domain.StructureColumn{
		{Name: "x", Origin: "missing", Type: "int"},
	}}); !isCode(err, domain.ErrCodeStructurePlanConflict) {
		t.Fatalf("vanished origin must conflict, got %v", err)
	}
	// Generated columns edit like any other: the renderer carries the
	// expression, the plan review covers it.
	edited, err := structureStepsOf(current, domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("a", "a", "int", false),
		draftColumn("b", "b", "int", false),
		{Name: "gen", Origin: "gen", Type: "int", Comment: "touched"},
	}})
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
	steps, err := structureStepsOf(current, echoDraft)
	if err != nil {
		t.Fatalf("an unchanged generated echo must plan cleanly, got %v", err)
	}
	if len(steps) != 0 {
		t.Fatalf("an unchanged echo must plan nothing, got %+v", steps)
	}
	// A draft that omits the generated column drops it like any other.
	dropped, dropErr := structureStepsOf(current, domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("a", "a", "int", false),
		draftColumn("b", "b", "int", false),
	}})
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
	// Renaming onto a current name collides.
	if err := planConflictOf(domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("a", "b", "int", false),
		draftColumn("b", "b", "int", false),
	}}); !isCode(err, domain.ErrCodeStructurePlanConflict) {
		t.Fatalf("rename onto a current name must conflict, got %v", err)
	}
	// An add of a current name collides before the drop reaches it.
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
	current := columnDefinition{Name: "c", Type: "varchar(20)", Nullable: true}

	// On a nullable column, no clause and an explicit "NULL" are the
	// same default — servers report both spellings, and a phantom
	// "default changed" on every 8.0 table would follow without this.
	noClause := draftColumn("c", "c", "varchar(20)", true)
	explicitNull := noClause
	explicitNull.Default = textPointer("NULL")
	if changedFields(&current, explicitNull).defaultClause {
		t.Fatal("nil and \"NULL\" must compare equal on a nullable column")
	}
	if !changedFields(&current, noClause).none() {
		t.Fatal("unchanged draft row must report no fields")
	}

	// Type spelling is normalized: case and inner whitespace do not
	// count.
	reSpelled := draftColumn("c", "c", "VARCHAR ( 20 )", true)
	if changedFields(&current, reSpelled).typ {
		t.Fatal("type spelling differences must not count as changes")
	}

	// An empty type text on a claimed row carries the current type — not
	// an edit (a phantom data_loss statement would follow without
	// this).
	if changedFields(&current, draftColumn("c", "c", "", true)).typ {
		t.Fatal("an empty draft type must carry the current type, not change it")
	}

	// OnUpdate's own stage word: "none" against a current clause flags the
	// drop (a misread leaves the clause stale or renders the word
	// verbatim — the server's 1064).
	currentOnUpdate := columnDefinition{Name: "touched", Type: "datetime",
		Extra: "DEFAULT_GENERATED on update CURRENT_TIMESTAMP"}
	stagedNone := domain.StructureColumn{Origin: "touched", Name: "touched", Type: "datetime"}
	stagedNone.OnUpdate = "none"
	if !changedFields(&currentOnUpdate, stagedNone).onUpdate {
		t.Fatal("a staged \"none\" against a current clause must plan the drop")
	}
	untouched := draftColumn("touched", "touched", "datetime", true)
	if changedFields(&currentOnUpdate, untouched).onUpdate {
		t.Fatal("an untouched draft must carry the current on-update clause")
	}
}

// The server drops a NULL default when it forces NOT NULL; the render
// must do the same, or the statement dies on the server's own refusal.
func TestRenderDropsNullDefaultOnNotNull(t *testing.T) {
	current := &columnDefinition{Name: "c", Type: "int", Nullable: true, Default: textPointer("NULL")}
	draft := draftColumn("c", "c", "int", true)
	draft.Primary = true // the server's rule: the render is NOT NULL, the draft flag stays untouched

	definition := renderColumnDefinition(draft, current, true)
	if !strings.Contains(definition, "NOT NULL") || strings.Contains(definition, "DEFAULT") {
		t.Fatalf("a NOT NULL render must drop the NULL default, got %s", definition)
	}
}

// A primary mark tightens nullability like an explicit NOT NULL: the
// tier is data_loss, whatever the raw flag says.
func TestStepTierPrimaryKeyTightensNullability(t *testing.T) {
	draft := draftColumn("c", "c", "int", true)
	draft.Primary = true
	tier := stepTier(structureStep{
		kind:    domain.StructureKindModify,
		column:  "c",
		current: &columnDefinition{Name: "c", Type: "int", Nullable: true},
		draft:   draft,
	}, true)
	if tier != domain.StructureTierDataLoss {
		t.Fatalf("want data_loss, got %s", tier)
	}
}

// The read-only gate fires before any statement: the server-side
// transaction_read_only switch does not cover DDL.
func TestApplyRefusesReadOnlyConn(t *testing.T) {
	conn := &Conn{readOnly: true}
	_, err := conn.ApplyStructureChange(context.Background(), domain.StructureSnapshot{}, domain.StructureDraft{}, "")
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeConnReadOnly {
		t.Fatalf("a read-only connection must refuse DDL with conn.read_only, got %v", err)
	}
}

// A failed dialect probe refuses the plan instead of assuming the
// default dialect: quoting under NO_BACKSLASH_ESCAPES with escape
// dialect rules writes corrupted strings.
type probeRefusedDriver struct{}

func (probeRefusedDriver) Open(string) (driver.Conn, error) { return probeRefusedConn{}, nil }

type probeRefusedConnector struct{}

func (probeRefusedConnector) Connect(context.Context) (driver.Conn, error) {
	return probeRefusedConn{}, nil
}
func (probeRefusedConnector) Driver() driver.Driver { return probeRefusedDriver{} }

type probeRefusedConn struct{}

func (probeRefusedConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("unused") }
func (probeRefusedConn) Close() error                        { return nil }
func (probeRefusedConn) Begin() (driver.Tx, error)           { return nil, errors.New("unused") }
func (probeRefusedConn) QueryContext(context.Context, string, []driver.NamedValue) (driver.Rows, error) {
	return nil, errors.New("session read refused")
}

// A probe that cannot read @@sql_mode must fail the plan: the default
// dialect fallback would quote statements the session misreads.
func TestPlanRefusesWhenDialectProbeFails(t *testing.T) {
	conn := &Conn{db: sql.OpenDB(probeRefusedConnector{})}
	_, err := conn.PlanStructureChange(context.Background(), domain.StructureSnapshot{}, domain.StructureDraft{})
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeDriverQuery {
		t.Fatalf("a failed dialect probe must refuse the plan as a query error, got %v", err)
	}
}

func TestStepTiers(t *testing.T) {
	cases := []struct {
		name     string
		kind     string
		current  *columnDefinition
		draft    domain.StructureColumn
		wantTier string
	}{
		{"comment only", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "int"},
			draftColumn("c", "c", "int", false),
			domain.StructureTierInstant},
		{"rename only", domain.StructureKindRename,
			&columnDefinition{Name: "c", Type: "int"},
			draftColumn("c", "d", "int", false),
			domain.StructureTierInstant},
		{"type reword", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "varchar(50)"},
			draftColumn("c", "c", "varchar(80)", true),
			domain.StructureTierRebuild},
		{"varchar narrowing", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "varchar(50)"},
			draftColumn("c", "c", "varchar(30)", true),
			domain.StructureTierDataLoss},
		{"int narrowing", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "bigint"},
			draftColumn("c", "c", "int", false),
			domain.StructureTierDataLoss},
		{"enum reword", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "enum('a','b')"},
			draftColumn("c", "c", "enum('a')", true),
			domain.StructureTierDataLoss},
		{"decimal precision narrowing", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "decimal(10,2)"},
			draftColumn("c", "c", "decimal(8,2)", true),
			domain.StructureTierDataLoss},
		{"null widening", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "int"},
			draftColumn("c", "c", "int", true),
			domain.StructureTierRebuild},
		{"null tightening", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "int", Nullable: true},
			draftColumn("c", "c", "int", false),
			domain.StructureTierDataLoss},
		{"drop", domain.StructureKindDrop, &columnDefinition{Name: "c", Type: "int"},
			domain.StructureColumn{Name: "c"},
			domain.StructureTierDataLoss},
		// A new column rewrites nothing stored: NOT NULL without a
		// default reads the type's implicit default.
		{"add nullable", domain.StructureKindAdd, nil,
			domain.StructureColumn{Name: "n", Type: "varchar(10)", Nullable: true},
			domain.StructureTierInstant},
		{"add required", domain.StructureKindAdd, nil,
			domain.StructureColumn{Name: "n", Type: "varchar(10)"},
			domain.StructureTierInstant},
		{"charset expansion", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "varchar(10)", Charset: sql.NullString{String: "utf8mb3", Valid: true}},
			domain.StructureColumn{Origin: "c", Name: "c", Type: "varchar(10)", Charset: "utf8mb4"},
			domain.StructureTierRebuild},
		{"charset unproven move", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "varchar(10)", Charset: sql.NullString{String: "utf8mb4", Valid: true}},
			domain.StructureColumn{Origin: "c", Name: "c", Type: "varchar(10)", Charset: "latin1"},
			domain.StructureTierDataLoss},
		{"collation only", domain.StructureKindModify,
			&columnDefinition{Name: "c", Type: "varchar(10)", Charset: sql.NullString{String: "utf8mb4", Valid: true}, Collation: sql.NullString{String: "utf8mb4_general_ci", Valid: true}},
			domain.StructureColumn{Origin: "c", Name: "c", Type: "varchar(10)", Charset: "utf8mb4", Collation: "utf8mb4_bin"},
			domain.StructureTierInstant},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			tier := stepTier(structureStep{
				kind: testCase.kind, column: testCase.draft.Name,
				current: testCase.current, draft: testCase.draft,
			}, true)
			if tier != testCase.wantTier {
				t.Fatalf("tier = %q, want %q", tier, testCase.wantTier)
			}
		})
	}

	// A narrowing and a NOT NULL tightening on one statement grade to
	// data loss.
	current := &columnDefinition{Name: "c", Type: "varchar(50)", Nullable: true}
	draft := draftColumn("c", "c", "varchar(30)", false)
	if tier := stepTier(structureStep{kind: domain.StructureKindModify, current: current, draft: draft}, true); tier != domain.StructureTierDataLoss {
		t.Fatalf("compound data loss: tier=%q", tier)
	}

	// A pure placement move: same definition, new position — the
	// server reorders by rebuilding.
	tier := stepTier(structureStep{
		kind: domain.StructureKindModify, current: &columnDefinition{Name: "c", Type: "int"},
		draft: draftColumn("c", "c", "int", false), positionAfter: "b",
	}, true)
	if tier != domain.StructureTierRebuild {
		t.Fatalf("position move tier: %q", tier)
	}
}

func TestStatementOrderAndWorstTier(t *testing.T) {
	current := []columnDefinition{
		{Name: "keep", Type: "int"},
		{Name: "edit", Type: "int"},
		{Name: "gone", Type: "int"},
	}
	draft := domain.StructureDraft{Columns: []domain.StructureColumn{
		draftColumn("keep", "keep", "int", false),
		draftColumn("edit", "edit", "bigint", false),
		{Name: "fresh", Type: "int", Nullable: true},
	}}
	steps, err := structureStepsOf(current, draft)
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

// TestSridLine pins the SHOW CREATE column-line matcher: leading
// indent, the version-comment spelling, and non-spatial lines.
func TestSridLine(t *testing.T) {
	cases := []struct {
		line string
		name string
		srid int
	}{
		{"  `spot` geometry NOT NULL /*!80003 SRID 4326 */ DEFAULT NULL,", "spot", 4326},
		{"`g` geometry SRID 2163 DEFAULT NULL,", "g", 2163},
		{"  `spot` point NOT NULL,", "", 0},
		{"  `id` int NOT NULL,", "", 0},
		{"PRIMARY KEY (`id`)", "", 0},
	}
	for _, testCase := range cases {
		matched := sridLine.FindStringSubmatch(testCase.line)
		if testCase.srid == 0 {
			if matched != nil {
				t.Errorf("%q must not match", testCase.line)
			}
			continue
		}
		if matched == nil || matched[1] != testCase.name {
			t.Errorf("%q: got %v, want name %q", testCase.line, matched, testCase.name)
			continue
		}
		if value, _ := strconv.Atoi(matched[2]); value != testCase.srid {
			t.Errorf("%q: got srid %q", testCase.line, matched[2])
		}
	}
}
