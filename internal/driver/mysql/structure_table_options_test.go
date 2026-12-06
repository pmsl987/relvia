package mysql

import (
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

func TestTableOptionClausesSpellingAndOrder(t *testing.T) {
	current := tableOptionsDefinition{
		engine: "InnoDB", charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci",
		rowFormat: "Dynamic", comment: "old", autoIncrement: "100",
	}
	draft := domain.StructureDraft{
		TableComment:  ptrString("new words"),
		Engine:        ptrString("MyISAM"),
		Charset:       ptrString("latin1"),
		Collation:     ptrString("latin1_swedish_ci"),
		RowFormat:     ptrString("compact"),
		AutoIncrement: ptrString("2500"),
	}
	clauses, tier, pair, err := tableOptionClauses(current, draft, true)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"ENGINE=MyISAM",
		"AUTO_INCREMENT=2500",
		"DEFAULT CHARSET=latin1",
		"COLLATE=latin1_swedish_ci",
		"ROW_FORMAT=COMPACT",
		"COMMENT='new words'",
	}
	if len(clauses) != len(want) {
		t.Fatalf("want %d clauses, got %v", len(want), clauses)
	}
	for index, clause := range want {
		if clauses[index] != clause {
			t.Fatalf("clause %d = %q, want %q (full: %v)", index, clauses[index], clause, clauses)
		}
	}
	if tier != domain.StructureTierRebuild {
		t.Fatalf("an engine clause grades the statement rebuild, got %s", tier)
	}
	if pair.charset != "latin1" || pair.collation != "latin1_swedish_ci" {
		t.Fatalf("the rendered pair must carry the staged values, got %+v", pair)
	}
}

func TestTableOptionClausesEchoSkips(t *testing.T) {
	current := tableOptionsDefinition{
		engine: "InnoDB", charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci",
		rowFormat: "Dynamic", comment: "old", autoIncrement: "100",
	}
	echo := domain.StructureDraft{
		TableComment:  ptrString("old"),
		Engine:        ptrString("innodb"),  // the catalog's CamelCase word, case-insensitive
		RowFormat:     ptrString("dynamic"), // same, and rendered uppercase when it differs
		AutoIncrement: ptrString("0100"),    // parses back to the current counter
	}
	clauses, tier, pair, err := tableOptionClauses(current, echo, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(clauses) != 0 {
		t.Fatalf("an unchanged echo must stage nothing, got %v", clauses)
	}
	if tier != domain.StructureTierInstant {
		t.Fatalf("an unchanged echo stays instant, got %s", tier)
	}
	if pair.charset != "" || pair.collation != "" {
		t.Fatalf("an unchanged echo validates no pair, got %+v", pair)
	}

	// A nil-everything draft is the absent form: no clauses, no pair.
	clauses, tier, pair, err = tableOptionClauses(current, domain.StructureDraft{}, true)
	if err != nil || len(clauses) != 0 || tier != domain.StructureTierInstant || pair != (optionPair{}) {
		t.Fatalf("nil draft: %v %s %+v %v", clauses, tier, pair, err)
	}

	// The counter normalizes on render: leading zeros render as the
	// bare decimal, and an empty string stages nothing.
	clauses, _, _, err = tableOptionClauses(current, domain.StructureDraft{AutoIncrement: ptrString("0200")}, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(clauses) != 1 || clauses[0] != "AUTO_INCREMENT=200" {
		t.Fatalf("the counter renders normalized, got %v", clauses)
	}
}

func TestTableOptionClausesTierGrading(t *testing.T) {
	current := tableOptionsDefinition{
		engine: "InnoDB", charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci", rowFormat: "Dynamic",
	}
	cases := []struct {
		name   string
		draft  domain.StructureDraft
		clause int // how many clauses the case renders
		tier   string
	}{
		{"engine", domain.StructureDraft{Engine: ptrString("MyISAM")}, 1, domain.StructureTierRebuild},
		{"row format", domain.StructureDraft{RowFormat: ptrString("COMPACT")}, 1, domain.StructureTierRebuild},
		{"counter", domain.StructureDraft{AutoIncrement: ptrString("2500")}, 1, domain.StructureTierInstant},
		{"charset", domain.StructureDraft{Charset: ptrString("latin1"), Collation: ptrString("latin1_swedish_ci")}, 2, domain.StructureTierInstant},
		{"comment", domain.StructureDraft{TableComment: ptrString("touched")}, 1, domain.StructureTierInstant},
	}
	for _, testCase := range cases {
		clauses, tier, _, err := tableOptionClauses(current, testCase.draft, true)
		if err != nil {
			t.Fatalf("%s: %v", testCase.name, err)
		}
		if len(clauses) != testCase.clause {
			t.Fatalf("%s: want %d clause(s), got %v", testCase.name, testCase.clause, clauses)
		}
		if tier != testCase.tier {
			t.Fatalf("%s: tier %s, want %s", testCase.name, tier, testCase.tier)
		}
	}
}

func TestTableOptionClausesAutoIncrementRefusals(t *testing.T) {
	current := tableOptionsDefinition{engine: "InnoDB", autoIncrement: "100"}
	for _, staged := range []string{"abc", "0", "-5", "12.5", " 1e3 ", "99999999999999999999999"} {
		_, _, _, err := tableOptionClauses(current, domain.StructureDraft{AutoIncrement: ptrString(staged)}, true)
		if err == nil || reasonCodeOf(t, err) != domain.StructureReasonTableAutoIncrementInvalid {
			t.Fatalf("counter %q must refuse with table_auto_increment_invalid, got %v", staged, err)
		}
	}
}

func TestTableOptionClausesPairProjections(t *testing.T) {
	current := tableOptionsDefinition{
		engine: "InnoDB", charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci",
	}
	// A charset alone renders one clause and validates nothing: MySQL
	// fills the missing COLLATE with the new charset's own default.
	clauses, _, pair, err := tableOptionClauses(current, domain.StructureDraft{Charset: ptrString("latin1")}, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(clauses) != 1 || clauses[0] != "DEFAULT CHARSET=latin1" {
		t.Fatalf("charset alone renders its clause: %v", clauses)
	}
	if pair != (optionPair{}) {
		t.Fatalf("charset alone validates no pair, got %+v", pair)
	}
	// A collation alone crossing charsets is legal the same way: MySQL
	// implies the charset from the collation.
	clauses, _, pair, err = tableOptionClauses(current, domain.StructureDraft{Collation: ptrString("latin1_swedish_ci")}, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(clauses) != 1 || clauses[0] != "COLLATE=latin1_swedish_ci" {
		t.Fatalf("collation alone renders its clause: %v", clauses)
	}
	if pair != (optionPair{}) {
		t.Fatalf("collation alone validates no pair, got %+v", pair)
	}
	// Both clauses rendering is the one judgeable pair — MySQL refuses
	// exactly this shape (error 1253) when the two cross-match.
	_, _, pair, err = tableOptionClauses(current, domain.StructureDraft{
		Charset: ptrString("latin1"), Collation: ptrString("utf8mb4_bin"),
	}, true)
	if err != nil {
		t.Fatal(err)
	}
	if pair.charset != "latin1" || pair.collation != "utf8mb4_bin" {
		t.Fatalf("the both-rendered pair carries the staged values, got %+v", pair)
	}
	// Charset and collation compare case-insensitively, like the
	// engine and row format: a differently-cased echo stages nothing.
	clauses, _, pair, err = tableOptionClauses(current, domain.StructureDraft{
		Charset: ptrString("UTF8MB4"), Collation: ptrString("UTF8MB4_0900_AI_CI"),
	}, true)
	if err != nil || len(clauses) != 0 || pair != (optionPair{}) {
		t.Fatalf("a case-folded echo stages nothing, got %v %+v (%v)", clauses, pair, err)
	}
}

func TestTableOptionClausesWordGate(t *testing.T) {
	current := tableOptionsDefinition{engine: "InnoDB", charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci"}
	for field, draft := range map[string]domain.StructureDraft{
		"engine":     {Engine: ptrString("InnoDB, DROP COLUMN secret")},
		"charset":    {Charset: ptrString("utf8mb4 DEFAULT CHARSET=latin1")},
		"collation":  {Collation: ptrString("utf8mb4_bin'; ")},
		"row_format": {RowFormat: ptrString("DYNAMIC, ADD COLUMN backdoor INT")},
	} {
		_, _, _, err := tableOptionClauses(current, draft, true)
		if err == nil || reasonCodeOf(t, err) != domain.StructureReasonTableOptionWordInvalid {
			t.Fatalf("%s with a clause separator must refuse with table_option_word_invalid, got %v", field, err)
		}
	}
	// A bare word of unknown vocabulary stays pass-through — the
	// server judges it at execution with its own error text.
	clauses, _, _, err := tableOptionClauses(current, domain.StructureDraft{RowFormat: ptrString("SPATIAL")}, true)
	if err != nil || len(clauses) != 1 || clauses[0] != "ROW_FORMAT=SPATIAL" {
		t.Fatalf("an unknown bare word renders for the server to judge, got %v (%v)", clauses, err)
	}
}

func TestTableOptionClausesCommentQuoting(t *testing.T) {
	current := tableOptionsDefinition{engine: "InnoDB", comment: `it's "fine"`}
	clauses, _, _, err := tableOptionClauses(current, domain.StructureDraft{TableComment: ptrString(`path c:\old`)}, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(clauses) != 1 || clauses[0] != `COMMENT='path c:\\old'` {
		t.Fatalf("backslash dialect on: %v", clauses)
	}
	clauses, _, _, err = tableOptionClauses(current, domain.StructureDraft{TableComment: ptrString(`path c:\old`)}, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(clauses) != 1 || clauses[0] != `COMMENT='path c:\old'` {
		t.Fatalf("NO_BACKSLASH_ESCAPES dialect keeps the raw backslash: %v", clauses)
	}
	// An equal comment stages nothing (a nil comment is the echo
	// suite's nil-everything case).
	clauses, _, _, err = tableOptionClauses(current, domain.StructureDraft{TableComment: ptrString(`it's "fine"`)}, true)
	if err != nil || len(clauses) != 0 {
		t.Fatalf("an equal comment stages nothing, got %v (%v)", clauses, err)
	}
}
