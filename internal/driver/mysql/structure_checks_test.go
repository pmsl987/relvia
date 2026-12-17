package mysql

import (
	"context"
	"strings"
	"testing"

	"github.com/ykan821/relvia/internal/domain"
)

func currentCheck(name, expression string, enforced bool) domain.CheckMeta {
	return domain.CheckMeta{Name: name, Expression: expression, Enforced: enforced}
}

func TestBareClauseStripsTheCatalogParenPair(t *testing.T) {
	if got := bareClause("(`total` >= 0)"); got != "`total` >= 0" {
		t.Fatalf("the stored paren pair strips, got %q", got)
	}
	if got := bareClause("((a) and (b))"); got != "(a) and (b)" {
		t.Fatalf("one layer strips, got %q", got)
	}
	if got := bareClause("(a) and (b)"); got != "(a) and (b)" {
		t.Fatalf("an early-closing pair stays, got %q", got)
	}
	if got := bareClause("`total` >= 0"); got != "`total` >= 0" {
		t.Fatalf("a bare clause passes through, got %q", got)
	}
}

func TestCheckEnforcementFromDDL(t *testing.T) {
	ddl := "CREATE TABLE `t` (\n" +
		"  `total` int DEFAULT NULL,\n" +
		"  CONSTRAINT `t_chk_1` CHECK (((`total` >= 0))),\n" +
		"  CONSTRAINT `t_chk_2` CHECK (((`total` > 0))) NOT ENFORCED\n" +
		") ENGINE=InnoDB"
	enforcement := checkEnforcementFromDDL(ddl)
	if !enforcement["t_chk_1"] {
		t.Fatalf("the default state reads enforced: %v", enforcement)
	}
	if enforcement["t_chk_2"] {
		t.Fatalf("the NOT ENFORCED word reads through: %v", enforcement)
	}
	// The server's back-compat spelling wraps the flag in a version
	// conditional comment (the real SHOW CREATE spelling).
	commented := "CREATE TABLE `t` (\n" +
		"  CONSTRAINT `t_chk_3` CHECK ((`total` > 0)) /*!80016 NOT ENFORCED */\n" +
		")"
	if enforcement := checkEnforcementFromDDL(commented); enforcement["t_chk_3"] {
		t.Fatalf("the commented flag reads through: %v", enforcement)
	}
	// A doubled backtick inside the quoted identifier: the line still
	// matches, and the name resolves to the catalog's own spelling.
	doubled := "CREATE TABLE `t` (\n" +
		"  CONSTRAINT `a``b` CHECK ((`total` > 0)) /*!80016 NOT ENFORCED */\n" +
		")"
	doubledEnforcement := checkEnforcementFromDDL(doubled)
	if doubledEnforcement["a`b"] {
		t.Fatalf("the doubled-backtick name resolves and reads its flag: %v", doubledEnforcement)
	}
}

func TestCheckAddClauseSpellsTheEnforcedState(t *testing.T) {
	clause := checkAddClause("orders_chk_1", "`total` >= 0", false)
	for _, want := range []string{
		"ADD CONSTRAINT `orders_chk_1`",
		"CHECK (`total` >= 0)",
		"NOT ENFORCED",
	} {
		if !strings.Contains(clause, want) {
			t.Fatalf("clause %q misses %q", clause, want)
		}
	}
	if clause := checkAddClause("orders_chk_1", "`total` >= 0", true); strings.Contains(clause, "NOT ENFORCED") {
		t.Fatalf("an enforced clause spells no state, got %q", clause)
	}
}

// refuseCheckNames runs the shared collision probe on check rows and
// codes the refusal the way the production call site does — the tests'
// spelling of the production call's accessors.
func refuseCheckNames(owners map[string]string, draft []domain.StructureCheck,
	current []domain.CheckMeta, claimed map[string]bool) error {
	name, owner, taken := schemaNameCollision(owners, draft, current, claimed,
		func(row domain.StructureCheck) (string, string) {
			return strings.TrimSpace(row.Name), row.Origin
		},
		func(check domain.CheckMeta) string { return check.Name })
	if !taken {
		return nil
	}
	return planConflict(domain.StructureReasonCheckNameExists,
		"the check name "+name+" is already used by "+owner,
		map[string]any{"name": name, "table": owner})
}

// The name gate's release semantics: the pure function takes the
// catalog's owner map verbatim, so the released-name cases need no
// connection.
func TestRefuseCheckNameCollisions(t *testing.T) {
	current := []domain.CheckMeta{
		currentCheck("orders_chk_1", "`total` >= 0", true),
		currentCheck("orders_chk_2", "`count` > 0", true),
	}
	// Both names live on this very table — the gate's catalog read is
	// schema-wide, the owner map does not care which table holds them.
	owners := map[string]string{"orders_chk_1": "orders", "orders_chk_2": "orders"}

	t.Run("a name a surviving constraint holds refuses", func(t *testing.T) {
		draft := []domain.StructureCheck{{Origin: "", Name: "orders_chk_2", Expression: "a > 0"}}
		// Both current names claimed: nothing releases, the gate refuses.
		claimed := map[string]bool{"orders_chk_1": true, "orders_chk_2": true}
		err := refuseCheckNames(owners, draft, current, claimed)
		if err == nil || reasonCodeOf(t, err) != domain.StructureReasonCheckNameExists {
			t.Fatalf("want check_name_exists, got %v", err)
		}
	})

	t.Run("a name the whole-grid drop releases is free", func(t *testing.T) {
		// orders_chk_2 appears in no draft row: the run drops it, so a
		// new constraint may re-take the name.
		draft := []domain.StructureCheck{{Origin: "", Name: "orders_chk_2", Expression: "a > 0"}}
		claimed := map[string]bool{"orders_chk_1": true}
		if err := refuseCheckNames(owners, draft, current, claimed); err != nil {
			t.Fatalf("the released name must pass, got %v", err)
		}
	})

	t.Run("a rename's origin drop releases the origin name", func(t *testing.T) {
		draft := []domain.StructureCheck{
			{Origin: "orders_chk_2", Name: "orders_chk_3", Expression: "`count` > 0"},
			{Origin: "", Name: "orders_chk_2", Expression: "a > 0"},
		}
		claimed := map[string]bool{"orders_chk_1": true, "orders_chk_2": true}
		if err := refuseCheckNames(owners, draft, current, claimed); err != nil {
			t.Fatalf("the renamed-away origin must free its name, got %v", err)
		}
	})

	t.Run("a same-name pair re-takes its own name and releases nothing", func(t *testing.T) {
		// A claimed-and-changed row on the same name drops and re-adds
		// orders_chk_1 — the name never leaves the table, so a second
		// row claiming it still refuses.
		draft := []domain.StructureCheck{
			{Origin: "orders_chk_1", Name: "orders_chk_1", Expression: "`total` > 0"},
			{Origin: "", Name: "orders_chk_1", Expression: "b > 0"},
		}
		claimed := map[string]bool{"orders_chk_1": true}
		err := refuseCheckNames(owners, draft, current, claimed)
		if err == nil || reasonCodeOf(t, err) != domain.StructureReasonCheckNameExists {
			t.Fatalf("want check_name_exists (duplicate in draft reaches the gate's owner map), got %v", err)
		}
	})
}

// The classification driver: rows that keep name == origin stay off the
// schema-scope name gate (the one catalog read), so the plan
// classifies without a pooled connection (nil is safe).
func classifyCheck(t *testing.T, current []domain.CheckMeta, draft []domain.StructureCheck) (checkPlan, error) {
	t.Helper()
	conn := &Conn{}
	return conn.checkChanges(context.Background(), nil, "s", current, draft, true)
}

func TestCheckChangesClassification(t *testing.T) {
	current := []domain.CheckMeta{currentCheck("orders_chk_1", "`total` >= 0", true)}

	t.Run("an echo renders nothing", func(t *testing.T) {
		draft := []domain.StructureCheck{
			{Origin: "orders_chk_1", Name: "orders_chk_1", Expression: "`total` >= 0"},
		}
		plan, err := classifyCheck(t, current, draft)
		if err != nil || !plan.empty() {
			t.Fatalf("the unchanged row renders no clauses, got %v %v", plan, err)
		}
	})

	t.Run("an expression change renders the drop+add pair on the same name", func(t *testing.T) {
		draft := []domain.StructureCheck{
			{Origin: "orders_chk_1", Name: "orders_chk_1", Expression: "`total` > 0"},
		}
		plan, err := classifyCheck(t, current, draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.drop) != 1 || len(plan.add) != 1 || len(plan.alter) != 0 {
			t.Fatalf("want one drop and one add, got %v / %v / %v", plan.drop, plan.alter, plan.add)
		}
		if !strings.Contains(plan.drop[0], "DROP CHECK `orders_chk_1`") {
			t.Fatalf("drop wrong: %q", plan.drop[0])
		}
		if !strings.Contains(plan.add[0], "CHECK (`total` > 0)") || strings.Contains(plan.add[0], "NOT ENFORCED") {
			t.Fatalf("add wrong: %q", plan.add[0])
		}
	})

	t.Run("the isolated enforced flip renders the narrow alter", func(t *testing.T) {
		flipped := false
		draft := []domain.StructureCheck{
			{Origin: "orders_chk_1", Name: "orders_chk_1", Expression: "`total` >= 0", Enforced: &flipped},
		}
		plan, err := classifyCheck(t, current, draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.alter) != 1 || len(plan.drop) != 0 || len(plan.add) != 0 {
			t.Fatalf("want one alter only, got %v / %v / %v", plan.drop, plan.alter, plan.add)
		}
		if !strings.Contains(plan.alter[0], "ALTER CHECK `orders_chk_1` NOT ENFORCED") {
			t.Fatalf("alter wrong: %q", plan.alter[0])
		}
	})

	t.Run("an isolated flip back to enforced spells the narrow alter's ENFORCED", func(t *testing.T) {
		restored := true
		current := []domain.CheckMeta{currentCheck("orders_chk_1", "`total` >= 0", false)}
		draft := []domain.StructureCheck{
			{Origin: "orders_chk_1", Name: "orders_chk_1", Expression: "`total` >= 0", Enforced: &restored},
		}
		plan, err := classifyCheck(t, current, draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.alter) != 1 || len(plan.drop) != 0 || len(plan.add) != 0 {
			t.Fatalf("want one alter only, got %v / %v / %v", plan.drop, plan.alter, plan.add)
		}
		if !strings.Contains(plan.alter[0], "ALTER CHECK `orders_chk_1` ENFORCED") ||
			strings.Contains(plan.alter[0], "NOT ENFORCED") {
			t.Fatalf("alter wrong: %q", plan.alter[0])
		}
	})

	t.Run("a not-enforced current constraint carries the flag through a condition pair", func(t *testing.T) {
		current := []domain.CheckMeta{currentCheck("orders_chk_1", "`total` >= 0", false)}
		draft := []domain.StructureCheck{
			{Origin: "orders_chk_1", Name: "orders_chk_1", Expression: "`total` > 0"},
		}
		plan, err := classifyCheck(t, current, draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.drop) != 1 || len(plan.add) != 1 {
			t.Fatalf("want the pair, got %v / %v / %v", plan.drop, plan.alter, plan.add)
		}
		if !strings.Contains(plan.add[0], "NOT ENFORCED") {
			t.Fatalf("the re-add must carry the current not-enforced state: %q", plan.add[0])
		}
	})

	t.Run("an unclaimed current constraint is the whole-grid drop", func(t *testing.T) {
		current := []domain.CheckMeta{
			currentCheck("orders_chk_1", "`total` >= 0", true),
			currentCheck("orders_chk_2", "`count` > 0", true),
		}
		draft := []domain.StructureCheck{
			{Origin: "orders_chk_1", Name: "orders_chk_1", Expression: "`total` >= 0"},
		}
		plan, err := classifyCheck(t, current, draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.drop) != 1 || !strings.Contains(plan.drop[0], "orders_chk_2") {
			t.Fatalf("the unclaimed constraint must drop, got %v", plan.drop)
		}
	})

	t.Run("the refusals code their causes", func(t *testing.T) {
		cases := []struct {
			name  string
			draft []domain.StructureCheck
			want  string
		}{
			{"empty name", []domain.StructureCheck{{Origin: "", Name: "  ", Expression: "a > 0"}}, "check_name_empty"},
			{"duplicate name", []domain.StructureCheck{
				{Origin: "orders_chk_1", Name: "orders_chk_1", Expression: "a > 0"},
				{Origin: "", Name: "orders_chk_1", Expression: "b > 0"},
			}, "check_name_exists"},
			{"stale origin", []domain.StructureCheck{{Origin: "gone", Name: "gone", Expression: "a > 0"}}, "check_origin_missing"},
			{"empty expression", []domain.StructureCheck{{Origin: "", Name: "orders_chk_9", Expression: "   "}}, "check_expression_empty"},
		}
		for _, testCase := range cases {
			_, err := classifyCheck(t, current, testCase.draft)
			if err == nil || reasonCodeOf(t, err) != testCase.want {
				t.Fatalf("%s: want reason %s, got %v", testCase.name, testCase.want, err)
			}
		}
	})

	t.Run("the expression shape gate refuses the splice shapes", func(t *testing.T) {
		cases := []string{
			// The early close is the clause splice: rendered as
			// CHECK (a > 0) , DROP COLUMN `x`), the tail becomes clauses.
			"a > 0) , DROP COLUMN `x`",
			// The markers eat the closing parenthesis and beyond.
			"a > 0 -- tail",
			"a > 0 # tail",
			"a /* c */ > 0",
		}
		for _, expression := range cases {
			draft := []domain.StructureCheck{{Origin: "", Name: "orders_chk_9", Expression: expression}}
			_, err := classifyCheck(t, current, draft)
			if err == nil || reasonCodeOf(t, err) != domain.StructureReasonValueInvalid {
				t.Fatalf("expression %q must refuse with value_invalid, got %v", expression, err)
			}
		}
		// A literal-hosted paren is not an early close: the condition
		// change renders the pair. The row keeps name == origin so the
		// classification stays off the schema-scope name gate (no
		// catalog read here).
		draft := []domain.StructureCheck{{
			Origin: "orders_chk_1", Name: "orders_chk_1",
			Expression: "`total` >= 0 AND `label` <> ')'",
		}}
		plan, err := classifyCheck(t, current, draft)
		if err != nil {
			t.Fatalf("the paren inside the literal must pass: %v", err)
		}
		if len(plan.add) != 1 || !strings.Contains(plan.add[0], "CHECK (`total` >= 0 AND `label` <> ')')") {
			t.Fatalf("the add wraps the bare condition once, got %v", plan.add)
		}
	})
}
