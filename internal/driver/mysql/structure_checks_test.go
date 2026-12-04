package mysql

import (
	"context"
	"strings"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

func liveCheck(name, expression string, enforced bool) domain.CheckMeta {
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

// The classification driver: rows that keep name == origin stay off the
// schema-scope name gate (the one catalog read), so the plan
// classifies without a pooled connection (nil is safe).
func classifyCheck(t *testing.T, live []domain.CheckMeta, draft []domain.StructureCheck) (checkPlan, error) {
	t.Helper()
	conn := &Conn{}
	return conn.checkChanges(context.Background(), nil, "s", live, draft)
}

func TestCheckChangesClassification(t *testing.T) {
	live := []domain.CheckMeta{liveCheck("orders_chk_1", "`total` >= 0", true)}

	t.Run("an echo renders nothing", func(t *testing.T) {
		draft := []domain.StructureCheck{
			{Origin: "orders_chk_1", Name: "orders_chk_1", Expression: "`total` >= 0"},
		}
		plan, err := classifyCheck(t, live, draft)
		if err != nil || !plan.empty() {
			t.Fatalf("the unchanged row renders no clauses, got %v %v", plan, err)
		}
	})

	t.Run("an expression change renders the drop+add pair on the same name", func(t *testing.T) {
		draft := []domain.StructureCheck{
			{Origin: "orders_chk_1", Name: "orders_chk_1", Expression: "`total` > 0"},
		}
		plan, err := classifyCheck(t, live, draft)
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
		plan, err := classifyCheck(t, live, draft)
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

	t.Run("an unclaimed live constraint is the whole-grid drop", func(t *testing.T) {
		live := []domain.CheckMeta{
			liveCheck("orders_chk_1", "`total` >= 0", true),
			liveCheck("orders_chk_2", "`count` > 0", true),
		}
		draft := []domain.StructureCheck{
			{Origin: "orders_chk_1", Name: "orders_chk_1", Expression: "`total` >= 0"},
		}
		plan, err := classifyCheck(t, live, draft)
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
			_, err := classifyCheck(t, live, testCase.draft)
			if err == nil || reasonCodeOf(t, err) != testCase.want {
				t.Fatalf("%s: want reason %s, got %v", testCase.name, testCase.want, err)
			}
		}
	})
}
