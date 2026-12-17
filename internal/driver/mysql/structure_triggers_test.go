package mysql

import (
	"context"
	"strings"
	"testing"

	"github.com/ykan821/relvia/internal/domain"
)

func currentTrigger(name, timing, event, body string, order int64) triggerDefinition {
	return triggerDefinition{Name: name, Timing: timing, Event: event, Body: body, Order: order}
}

// The classification driver: rows that keep name == origin stay off the
// schema-scope name gate (the one catalog read), so the plan
// classifies without a pooled connection (nil is safe).
func classifyTrigger(t *testing.T, current []triggerDefinition, draft []domain.StructureTrigger) (triggerPlan, error) {
	t.Helper()
	conn := &Conn{}
	return conn.triggerChanges(context.Background(), nil, "s", "t", current, draft)
}

func TestTriggerCreateClauseSpellsTheWords(t *testing.T) {
	body := "SET NEW.updated_at = CURRENT_TIMESTAMP"
	clause := triggerCreateClause("shop", "orders", "orders_trg_1", "BEFORE", "INSERT", body, "")
	for _, want := range []string{
		"CREATE TRIGGER `shop`.`orders_trg_1`",
		" BEFORE INSERT ON `shop`.`orders` ",
		" FOR EACH ROW " + body,
	} {
		if !strings.Contains(clause, want) {
			t.Fatalf("clause %q misses %q", clause, want)
		}
	}
	if strings.Contains(clause, "PRECEDES") {
		t.Fatalf("a clauseless create spells no order word, got %q", clause)
	}

	// The PRECEDES reference sits between FOR EACH ROW and the body
	// (the grammar's slot).
	preceding := triggerCreateClause("shop", "orders", "orders_trg_1", "AFTER", "UPDATE", body, "orders_trg_2")
	if !strings.Contains(preceding, " FOR EACH ROW PRECEDES `orders_trg_2` "+body) {
		t.Fatalf("the order clause sits in the wrong slot, got %q", preceding)
	}

	if drop := triggerDropClause("shop", "orders_trg_1"); drop != "DROP TRIGGER `shop`.`orders_trg_1`" {
		t.Fatalf("drop wrong: %q", drop)
	}
}

func TestTriggerChangesClassification(t *testing.T) {
	current := []triggerDefinition{
		currentTrigger("orders_trg_1", "BEFORE", "INSERT", "SET NEW.updated_at = CURRENT_TIMESTAMP", 1),
	}

	t.Run("an echo renders nothing", func(t *testing.T) {
		draft := []domain.StructureTrigger{
			{Origin: "orders_trg_1", Name: "orders_trg_1", Timing: "BEFORE", Event: "INSERT",
				Body: "SET NEW.updated_at = CURRENT_TIMESTAMP"},
		}
		plan, err := classifyTrigger(t, current, draft)
		if err != nil || !plan.empty() {
			t.Fatalf("the unchanged row renders no statements, got %v %v", plan, err)
		}
	})

	t.Run("an echo ignores the words' spelling", func(t *testing.T) {
		draft := []domain.StructureTrigger{
			{Origin: "orders_trg_1", Name: "orders_trg_1", Timing: "before", Event: "insert",
				Body: "SET NEW.updated_at = CURRENT_TIMESTAMP"},
		}
		plan, err := classifyTrigger(t, current, draft)
		if err != nil || !plan.empty() {
			t.Fatalf("a re-spelled word is not an edit, got %v %v", plan, err)
		}
	})

	t.Run("a body change renders the drop+create pair on the same name", func(t *testing.T) {
		draft := []domain.StructureTrigger{
			{Origin: "orders_trg_1", Name: "orders_trg_1", Timing: "BEFORE", Event: "INSERT",
				Body: "SET NEW.updated_at = NOW()"},
		}
		plan, err := classifyTrigger(t, current, draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.drop) != 1 || len(plan.create) != 1 {
			t.Fatalf("want one drop and one create, got %v / %v", plan.drop, plan.create)
		}
		if plan.drop[0].sql != "DROP TRIGGER `s`.`orders_trg_1`" {
			t.Fatalf("drop wrong: %q", plan.drop[0].sql)
		}
		if !strings.Contains(plan.create[0].sql, "CREATE TRIGGER `s`.`orders_trg_1` BEFORE INSERT ON `s`.`t` FOR EACH ROW SET NEW.updated_at = NOW()") {
			t.Fatalf("create wrong: %q", plan.create[0].sql)
		}
		if strings.Contains(plan.create[0].sql, "PRECEDES") {
			t.Fatalf("the group's sole trigger pins no slot: %q", plan.create[0].sql)
		}
	})

	t.Run("a timing edit leaves its group and pins no slot", func(t *testing.T) {
		current := []triggerDefinition{
			currentTrigger("orders_trg_1", "BEFORE", "INSERT", "SET NEW.a = 1", 1),
			currentTrigger("orders_trg_2", "BEFORE", "INSERT", "SET NEW.b = 2", 2),
		}
		// Both rows claimed: the echo holds orders_trg_1's slot, the
		// mover leaves for the AFTER group.
		draft := []domain.StructureTrigger{
			{Origin: "orders_trg_1", Name: "orders_trg_1", Timing: "BEFORE", Event: "INSERT",
				Body: "SET NEW.a = 1"},
			{Origin: "orders_trg_2", Name: "orders_trg_2", Timing: "AFTER", Event: "INSERT",
				Body: "SET NEW.b = 2"},
		}
		plan, err := classifyTrigger(t, current, draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.drop) != 1 || len(plan.create) != 1 {
			t.Fatalf("want the pair, got %v / %v", plan.drop, plan.create)
		}
		if strings.Contains(plan.create[0].sql, "PRECEDES") {
			t.Fatalf("a group mover pins no slot: %q", plan.create[0].sql)
		}
	})

	t.Run("an unclaimed current trigger is the whole-grid drop", func(t *testing.T) {
		current := []triggerDefinition{
			currentTrigger("orders_trg_1", "BEFORE", "INSERT", "SET NEW.a = 1", 1),
			currentTrigger("orders_trg_2", "BEFORE", "INSERT", "SET NEW.b = 2", 2),
		}
		draft := []domain.StructureTrigger{
			{Origin: "orders_trg_1", Name: "orders_trg_1", Timing: "BEFORE", Event: "INSERT",
				Body: "SET NEW.a = 1"},
		}
		plan, err := classifyTrigger(t, current, draft)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.drop) != 1 || plan.drop[0].name != "orders_trg_2" {
			t.Fatalf("the unclaimed trigger must drop, got %v", plan.drop)
		}
		if len(plan.create) != 0 {
			t.Fatalf("an echo renders no create, got %v", plan.create)
		}
	})

	t.Run("the refusals code their causes", func(t *testing.T) {
		cases := []struct {
			name  string
			draft []domain.StructureTrigger
			want  string
		}{
			{"empty name", []domain.StructureTrigger{
				{Origin: "", Name: "  ", Timing: "BEFORE", Event: "INSERT", Body: "SET NEW.a = 1"},
			}, "trigger_name_empty"},
			{"duplicate name", []domain.StructureTrigger{
				{Origin: "orders_trg_1", Name: "orders_trg_1", Timing: "BEFORE", Event: "INSERT", Body: "SET NEW.a = 2"},
				{Origin: "", Name: "orders_trg_1", Timing: "BEFORE", Event: "INSERT", Body: "SET NEW.a = 3"},
			}, "trigger_name_exists"},
			{"stale origin", []domain.StructureTrigger{
				{Origin: "gone", Name: "gone", Timing: "BEFORE", Event: "INSERT", Body: "SET NEW.a = 1"},
			}, "trigger_origin_missing"},
			{"empty body", []domain.StructureTrigger{
				{Origin: "", Name: "orders_trg_9", Timing: "BEFORE", Event: "INSERT", Body: "   "},
			}, "trigger_body_empty"},
			{"invalid timing", []domain.StructureTrigger{
				{Origin: "", Name: "orders_trg_9", Timing: "WHEN", Event: "INSERT", Body: "SET NEW.a = 1"},
			}, "trigger_timing_invalid"},
			{"invalid event", []domain.StructureTrigger{
				{Origin: "", Name: "orders_trg_9", Timing: "BEFORE", Event: "SELECT", Body: "SET NEW.a = 1"},
			}, "trigger_event_invalid"},
		}
		for _, testCase := range cases {
			_, err := classifyTrigger(t, current, testCase.draft)
			if err == nil || reasonCodeOf(t, err) != testCase.want {
				t.Fatalf("%s: want reason %s, got %v", testCase.name, testCase.want, err)
			}
		}
	})
}

// The slot-restore driver: orderTriggerCreates is pure, so the ordering
// semantics run without a connection — synthetic current sets carry the
// catalog's ACTION_ORDER and the inputs are hand-built from the draft
// the classifier would produce.
func TestTriggerSlotRestoreOrder(t *testing.T) {
	t.Run("the recreated first trigger pins its renamed successor's post-draft name", func(t *testing.T) {
		current := []triggerDefinition{
			currentTrigger("orders_trg_a", "BEFORE", "INSERT", "SET NEW.a = 1", 1),
			currentTrigger("orders_trg_b", "BEFORE", "INSERT", "SET NEW.b = 2", 2),
		}
		creates := []triggerCreate{
			{name: "orders_trg_a", timing: "BEFORE", event: "INSERT", body: "SET NEW.a = 9",
				originName: "orders_trg_a", originSlot: 1, stayGroup: true},
			{name: "orders_trg_c", timing: "BEFORE", event: "INSERT", body: "SET NEW.b = 2",
				originName: "orders_trg_b", originSlot: 2, stayGroup: true},
		}
		claimRow := map[string]claimedTrigger{
			"orders_trg_a": {name: "orders_trg_a", timing: "BEFORE", event: "INSERT"},
			"orders_trg_b": {name: "orders_trg_c", timing: "BEFORE", event: "INSERT"},
		}
		statements := orderTriggerCreates("s", "t", creates, current, claimRow)
		if len(statements) != 2 {
			t.Fatalf("want two creates, got %v", statements)
		}
		// Execution order: the deeper slot first — the renamed
		// successor (no successor of its own, no clause), then the
		// first trigger pinning itself before it under the new name.
		if statements[0].name != "orders_trg_c" || strings.Contains(statements[0].sql, "PRECEDES") {
			t.Fatalf("the deepest slot runs first and unpinned, got %v", statements)
		}
		if statements[1].name != "orders_trg_a" ||
			!strings.Contains(statements[1].sql, "PRECEDES `orders_trg_c`") {
			t.Fatalf("the pinned create must reference the post-draft name, got %q", statements[1].sql)
		}
	})

	t.Run("a dropped successor is skipped for the next survivor", func(t *testing.T) {
		current := []triggerDefinition{
			currentTrigger("orders_trg_a", "BEFORE", "INSERT", "SET NEW.a = 1", 1),
			currentTrigger("orders_trg_b", "BEFORE", "INSERT", "SET NEW.b = 2", 2),
			currentTrigger("orders_trg_c", "BEFORE", "INSERT", "SET NEW.c = 3", 3),
		}
		// orders_trg_b appears in no claim: the run drops it, so the
		// scan skips straight to the echo sibling past it.
		creates := []triggerCreate{
			{name: "orders_trg_a", timing: "BEFORE", event: "INSERT", body: "SET NEW.a = 9",
				originName: "orders_trg_a", originSlot: 1, stayGroup: true},
		}
		claimRow := map[string]claimedTrigger{
			"orders_trg_a": {name: "orders_trg_a", timing: "BEFORE", event: "INSERT"},
			"orders_trg_c": {name: "orders_trg_c", timing: "BEFORE", event: "INSERT"},
		}
		statements := orderTriggerCreates("s", "t", creates, current, claimRow)
		if len(statements) != 1 || !strings.Contains(statements[0].sql, "PRECEDES `orders_trg_c`") {
			t.Fatalf("the create must skip past the dropped successor, got %v", statements)
		}
	})

	t.Run("a successor that left the group is skipped", func(t *testing.T) {
		current := []triggerDefinition{
			currentTrigger("orders_trg_a", "BEFORE", "INSERT", "SET NEW.a = 1", 1),
			currentTrigger("orders_trg_b", "BEFORE", "INSERT", "SET NEW.b = 2", 2),
		}
		creates := []triggerCreate{
			{name: "orders_trg_a", timing: "BEFORE", event: "INSERT", body: "SET NEW.a = 9",
				originName: "orders_trg_a", originSlot: 1, stayGroup: true},
			{name: "orders_trg_b", timing: "BEFORE", event: "UPDATE", body: "SET NEW.b = 2",
				originName: "orders_trg_b", originSlot: 2},
		}
		claimRow := map[string]claimedTrigger{
			"orders_trg_a": {name: "orders_trg_a", timing: "BEFORE", event: "INSERT"},
			"orders_trg_b": {name: "orders_trg_b", timing: "BEFORE", event: "UPDATE"},
		}
		statements := orderTriggerCreates("s", "t", creates, current, claimRow)
		if len(statements) != 2 {
			t.Fatalf("want two creates, got %v", statements)
		}
		if strings.Contains(statements[0].sql, "PRECEDES") {
			t.Fatalf("the moved-out sibling pins nothing in the old group, got %q", statements[0].sql)
		}
		if strings.Contains(statements[1].sql, "PRECEDES") {
			t.Fatalf("the mover must ride unpinned, got %q", statements[1].sql)
		}
	})

	t.Run("an all-recreated group chains through the descending slot order", func(t *testing.T) {
		stayer := func(name, body string, slot int64) triggerCreate {
			return triggerCreate{name: name, timing: "BEFORE", event: "INSERT", body: body,
				originName: name, originSlot: slot, stayGroup: true}
		}
		current := []triggerDefinition{
			currentTrigger("orders_trg_a", "BEFORE", "INSERT", "SET NEW.a = 1", 1),
			currentTrigger("orders_trg_b", "BEFORE", "INSERT", "SET NEW.b = 2", 2),
			currentTrigger("orders_trg_c", "BEFORE", "INSERT", "SET NEW.c = 3", 3),
		}
		creates := []triggerCreate{
			stayer("orders_trg_a", "SET NEW.a = 9", 1),
			stayer("orders_trg_b", "SET NEW.b = 9", 2),
			stayer("orders_trg_c", "SET NEW.c = 9", 3),
		}
		claimRow := map[string]claimedTrigger{
			"orders_trg_a": {name: "orders_trg_a", timing: "BEFORE", event: "INSERT"},
			"orders_trg_b": {name: "orders_trg_b", timing: "BEFORE", event: "INSERT"},
			"orders_trg_c": {name: "orders_trg_c", timing: "BEFORE", event: "INSERT"},
		}
		statements := orderTriggerCreates("s", "t", creates, current, claimRow)
		if len(statements) != 3 {
			t.Fatalf("want three creates, got %v", statements)
		}
		wantName := []string{"orders_trg_c", "orders_trg_b", "orders_trg_a"}
		for index, name := range wantName {
			if statements[index].name != name {
				t.Fatalf("statement %d: want %s, got %s", index, name, statements[index].name)
			}
		}
		if strings.Contains(statements[0].sql, "PRECEDES") {
			t.Fatalf("the deepest slot runs unpinned, got %q", statements[0].sql)
		}
		if !strings.Contains(statements[1].sql, "PRECEDES `orders_trg_c`") {
			t.Fatalf("the middle create must pin to its successor, got %q", statements[1].sql)
		}
		if !strings.Contains(statements[2].sql, "PRECEDES `orders_trg_b`") {
			t.Fatalf("the first create must pin to its successor, got %q", statements[2].sql)
		}
	})

	t.Run("a BEFORE create never references across its group", func(t *testing.T) {
		current := []triggerDefinition{
			currentTrigger("orders_trg_a", "BEFORE", "INSERT", "SET NEW.a = 1", 1),
			currentTrigger("orders_trg_x", "AFTER", "DELETE", "SET NEW.x = 9", 1),
		}
		creates := []triggerCreate{
			{name: "orders_trg_a", timing: "BEFORE", event: "INSERT", body: "SET NEW.a = 2",
				originName: "orders_trg_a", originSlot: 1, stayGroup: true},
		}
		claimRow := map[string]claimedTrigger{
			"orders_trg_a": {name: "orders_trg_a", timing: "BEFORE", event: "INSERT"},
			"orders_trg_x": {name: "orders_trg_x", timing: "AFTER", event: "DELETE"},
		}
		statements := orderTriggerCreates("s", "t", creates, current, claimRow)
		if len(statements) != 1 || strings.Contains(statements[0].sql, "PRECEDES") {
			t.Fatalf("another group's trigger is no successor, got %v", statements)
		}
	})

	t.Run("a group mover and draft adds follow the stayers in name order", func(t *testing.T) {
		current := []triggerDefinition{
			currentTrigger("orders_trg_a", "BEFORE", "INSERT", "SET NEW.a = 1", 1),
			currentTrigger("orders_trg_x", "BEFORE", "UPDATE", "SET NEW.x = 9", 1),
		}
		creates := []triggerCreate{
			{name: "orders_trg_z", timing: "BEFORE", event: "INSERT", body: "SET NEW.z = 1"},
			{name: "orders_trg_m", timing: "BEFORE", event: "UPDATE", body: "SET NEW.m = 1", originName: "orders_trg_x", originSlot: 1},
			{name: "orders_trg_a", timing: "BEFORE", event: "INSERT", body: "SET NEW.a = 2", originName: "orders_trg_a", originSlot: 1, stayGroup: true},
			{name: "orders_trg_b", timing: "BEFORE", event: "INSERT", body: "SET NEW.b = 1"},
		}
		claimRow := map[string]claimedTrigger{
			"orders_trg_a": {name: "orders_trg_a", timing: "BEFORE", event: "INSERT"},
			"orders_trg_x": {name: "orders_trg_m", timing: "BEFORE", event: "UPDATE"},
		}
		statements := orderTriggerCreates("s", "t", creates, current, claimRow)
		wantName := []string{"orders_trg_a", "orders_trg_b", "orders_trg_z", "orders_trg_m"}
		if len(statements) != len(wantName) {
			t.Fatalf("want %d statements, got %v", len(wantName), statements)
		}
		for index, name := range wantName {
			if statements[index].name != name {
				t.Fatalf("statement %d: want %s, got %s (%v)", index, name, statements[index].name, statements)
			}
		}
		// The stayer orders before the draft adds inside its group — by
		// creation order, not a clause: a pin only names a current
		// claimed survivor, never a brand-new trigger. The mover's own
		// create rides its new group's tail, unpinned.
		if strings.Contains(statements[0].sql, "PRECEDES") {
			t.Fatalf("a stayer with no surviving successor pins nothing, got %q", statements[0].sql)
		}
		if strings.Contains(statements[3].sql, "PRECEDES") {
			t.Fatalf("the mover must ride unpinned, got %q", statements[3].sql)
		}
	})
}

// refuseTriggerNames runs the shared collision probe on trigger rows
// and codes the refusal the way the production call site does — the
// tests' spelling of the production call's accessors.
func refuseTriggerNames(owners map[string]string, draft []domain.StructureTrigger,
	current []triggerDefinition, claimed map[string]bool) error {
	name, owner, taken := schemaNameCollision(owners, draft, current, claimed,
		func(row domain.StructureTrigger) (string, string) {
			return strings.TrimSpace(row.Name), row.Origin
		},
		func(definition triggerDefinition) string { return definition.Name })
	if !taken {
		return nil
	}
	return planConflict(domain.StructureReasonTriggerNameExists,
		"the trigger name "+name+" is already used by "+owner,
		map[string]any{"name": name, "table": owner})
}

// The name gate's release semantics: the pure function takes the
// catalog's owner map verbatim, so the released-name cases need no
// connection.
func TestRefuseTriggerNameCollisions(t *testing.T) {
	current := []triggerDefinition{
		currentTrigger("orders_trg_1", "BEFORE", "INSERT", "SET NEW.a = 1", 1),
		currentTrigger("orders_trg_2", "BEFORE", "INSERT", "SET NEW.b = 2", 2),
	}
	// Both names live on this very table — the gate's catalog read is
	// schema-wide, the owner map does not care which table holds them.
	owners := map[string]string{"orders_trg_1": "orders", "orders_trg_2": "orders"}

	t.Run("a name a surviving trigger holds refuses", func(t *testing.T) {
		draft := []domain.StructureTrigger{
			{Origin: "", Name: "orders_trg_2", Timing: "BEFORE", Event: "INSERT", Body: "SET NEW.a = 1"},
		}
		// Both current names claimed: nothing releases, the gate refuses.
		claimed := map[string]bool{"orders_trg_1": true, "orders_trg_2": true}
		err := refuseTriggerNames(owners, draft, current, claimed)
		if err == nil || reasonCodeOf(t, err) != domain.StructureReasonTriggerNameExists {
			t.Fatalf("want trigger_name_exists, got %v", err)
		}
	})

	t.Run("a name the whole-grid drop releases is free", func(t *testing.T) {
		draft := []domain.StructureTrigger{
			{Origin: "", Name: "orders_trg_2", Timing: "BEFORE", Event: "INSERT", Body: "SET NEW.a = 1"},
		}
		claimed := map[string]bool{"orders_trg_1": true}
		if err := refuseTriggerNames(owners, draft, current, claimed); err != nil {
			t.Fatalf("the released name must pass, got %v", err)
		}
	})

	t.Run("a rename's origin drop releases the origin name", func(t *testing.T) {
		draft := []domain.StructureTrigger{
			{Origin: "orders_trg_2", Name: "orders_trg_3", Timing: "BEFORE", Event: "INSERT", Body: "SET NEW.b = 2"},
			{Origin: "", Name: "orders_trg_2", Timing: "BEFORE", Event: "INSERT", Body: "SET NEW.a = 1"},
		}
		claimed := map[string]bool{"orders_trg_1": true, "orders_trg_2": true}
		if err := refuseTriggerNames(owners, draft, current, claimed); err != nil {
			t.Fatalf("the renamed-away origin must free its name, got %v", err)
		}
	})

	t.Run("a same-name pair re-takes its own name and releases nothing", func(t *testing.T) {
		// A claimed-and-changed row on the same name drops and
		// re-creates orders_trg_1 — the name never leaves the schema,
		// so a second row claiming it still refuses.
		draft := []domain.StructureTrigger{
			{Origin: "orders_trg_1", Name: "orders_trg_1", Timing: "BEFORE", Event: "INSERT", Body: "SET NEW.a = 9"},
			{Origin: "", Name: "orders_trg_1", Timing: "BEFORE", Event: "INSERT", Body: "SET NEW.a = 1"},
		}
		claimed := map[string]bool{"orders_trg_1": true}
		err := refuseTriggerNames(owners, draft, current, claimed)
		if err == nil || reasonCodeOf(t, err) != domain.StructureReasonTriggerNameExists {
			t.Fatalf("want trigger_name_exists (duplicate in draft reaches the gate's owner map), got %v", err)
		}
	})
}
