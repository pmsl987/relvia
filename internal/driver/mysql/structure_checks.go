package mysql

// The checks section's plan: the draft's check rows resolve against
// the current constraints, and MySQL's missing rename or in-place
// rewrite means every definition change renders a DROP+ADD pair —
// only the isolated enforced flip renders the narrower ALTER CHECK.
// Clause order follows semantics: the DROP CHECK clauses run before
// the column and index drops (a dropped constraint releases its
// columns), the ALTER CHECK and ADD CHECK clauses run before the
// foreign key adds — a check validates the final column state the
// same ALTER produces.

import (
	"context"
	"database/sql"
	"regexp"
	"sort"
	"strings"

	"github.com/ykan821/kingfisher/internal/domain"
)

// checkLine matches one SHOW CREATE TABLE constraint line for a check:
// CONSTRAINT `name` CHECK (...)[ NOT ENFORCED]. The name span takes
// backtick-doubling into account (a doubled backtick spells a literal
// backtick inside the quoted identifier); a name that still fails to
// match reads enforced downstream — the missing key is the flag's
// default.
var checkLine = regexp.MustCompile("^\\s*CONSTRAINT\\s+`((?:[^`]|``)+)`\\s+CHECK\\b")

// checkEnforcementFromDDL reads the enforced flag per constraint name
// off a SHOW CREATE TABLE document. The word is the line's trailing
// token, possibly inside a version conditional comment (the server's
// own back-compat spelling, `/*!80016 NOT ENFORCED */`) — a clause
// ends inside its closing paren, so a line ending in the bare word
// can only spell the flag; a line without it reads enforced (the
// server's default, and MariaDB's only state).
func checkEnforcementFromDDL(ddl string) map[string]bool {
	enforcement := map[string]bool{}
	for _, line := range strings.Split(ddl, "\n") {
		matched := checkLine.FindStringSubmatch(line)
		if matched == nil {
			continue
		}
		name := strings.ReplaceAll(matched[1], "``", "`")
		trailing := strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(line), "*/"))
		enforcement[name] = !strings.HasSuffix(trailing, "NOT ENFORCED")
	}
	return enforcement
}

// checkPlan carries the section's clauses in the mandated order:
// drops before the column/index drops, alters and adds after
// everything else.
type checkPlan struct {
	drop  []string
	alter []string
	add   []string
}

func (plan checkPlan) empty() bool {
	return len(plan.drop) == 0 && len(plan.alter) == 0 && len(plan.add) == 0
}

// bareClause strips the outer paren pair the catalog stores around
// every check clause (SHOW CREATE reads ((expr)) where the clause is
// (expr)): the display and the rendered clause wrap their own. The
// depth scan counts quoted parens too — a false "closes early" just
// leaves the text unstripped, the safe side.
func bareClause(clause string) string {
	clause = strings.TrimSpace(clause)
	if len(clause) < 2 || clause[0] != '(' || clause[len(clause)-1] != ')' {
		return clause
	}
	depth := 0
	for index, char := range clause {
		switch char {
		case '(':
			depth++
		case ')':
			depth--
			if depth == 0 && index != len(clause)-1 {
				return clause
			}
		}
	}
	if depth != 0 {
		return clause
	}
	return strings.TrimSpace(clause[1 : len(clause)-1])
}

// checkDefinitions reads the table's current check constraints over the
// plan's pooled connection — table_constraints locates the table
// (the clause table names none), the join carries the clause, and the
// enforced flag comes off SHOW CREATE TABLE (the clause table does
// not carry it). A read failure fails the plan — an empty set must
// never read as "no checks" downstream.
func (conn *Conn) checkDefinitions(ctx context.Context, pooled *sql.Conn, schema, table string) ([]domain.CheckMeta, error) {
	rows, err := pooled.QueryContext(ctx, `
		SELECT tc.constraint_name, cc.check_clause
		FROM information_schema.table_constraints tc
		JOIN information_schema.check_constraints cc
		  ON cc.constraint_schema = tc.constraint_schema
		 AND cc.constraint_name = tc.constraint_name
		WHERE tc.table_schema = ? AND tc.table_name = ?
		  AND tc.constraint_type = 'CHECK'
		ORDER BY tc.constraint_name`, schema, table)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	checks := make([]domain.CheckMeta, 0, 2)
	for rows.Next() {
		var name, clause string
		if err := rows.Scan(&name, &clause); err != nil {
			return nil, err
		}
		checks = append(checks, domain.CheckMeta{
			Name:       name,
			Expression: bareClause(clause),
		})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	row := pooled.QueryRowContext(ctx, "SHOW CREATE TABLE "+quoteIdent(schema)+"."+quoteIdent(table))
	var createName, ddl string
	if err := row.Scan(&createName, &ddl); err != nil {
		return nil, conn.wrapQueryError(err)
	}
	enforcement := checkEnforcementFromDDL(ddl)
	for index := range checks {
		checks[index].Enforced = enforcement[checks[index].Name]
	}
	return checks, nil
}

// checkChanges resolves the draft's check rows against the current
// constraints. Whole-grid semantics: a current constraint no draft row
// claims is dropped; a claimed row whose effective definition changed
// renders a DROP+ADD pair (MySQL has no rename or in-place rewrite),
// and the isolated enforced flip renders the narrower ALTER CHECK.
// The expression is opaque text — no column gate; the server's own
// error carries at apply.
func (conn *Conn) checkChanges(
	ctx context.Context,
	pooled *sql.Conn,
	schema string,
	current []domain.CheckMeta,
	draft []domain.StructureCheck,
	backslashEscapes bool,
) (checkPlan, error) {
	// A nil draft carries no check edits at all (the field's absent
	// form); a non-nil slice is the target set, empty included. The nil
	// path also skips the local gates on purpose: a draft that edits no
	// constraints cannot collide.
	if draft == nil {
		return checkPlan{}, nil
	}
	if len(draft) == 0 && len(current) == 0 {
		return checkPlan{}, nil
	}

	currentByName := make(map[string]*domain.CheckMeta, len(current))
	for index := range current {
		currentByName[current[index].Name] = &current[index]
	}
	claimed := make(map[string]bool, len(draft))
	for _, row := range draft {
		if row.Origin != "" {
			claimed[row.Origin] = true
		}
	}

	plan := checkPlan{}
	// Whole-grid drops: a current constraint no draft row claims. A
	// claimed-and-changed constraint drops with its pair below.
	for _, check := range current {
		if !claimed[check.Name] {
			plan.drop = append(plan.drop, "DROP CHECK "+quoteIdent(check.Name))
		}
	}

	seen := make(map[string]bool, len(draft))
	for _, row := range draft {
		name := strings.TrimSpace(row.Name)
		if name == "" {
			return checkPlan{}, planConflict(domain.StructureReasonCheckNameEmpty,
				"check name is empty", nil)
		}
		if seen[name] {
			return checkPlan{}, planConflict(domain.StructureReasonCheckNameExists,
				"duplicate check name in the draft: "+name,
				map[string]any{"name": name})
		}
		seen[name] = true

		// A stale origin — the current constraint the row claims to edit
		// is gone (dropped by another session since the load) — refuses
		// instead of silently rebuilding it as a new constraint.
		if row.Origin != "" && currentByName[row.Origin] == nil {
			return checkPlan{}, planConflict(domain.StructureReasonCheckOriginMissing,
				"the check "+row.Origin+" no longer exists: the table may have been altered by another session; refresh and retry",
				map[string]any{"name": row.Origin})
		}
		currentRow := currentByName[row.Origin]

		// The unchanged check runs first: a row the server already
		// holds renders no clauses — and no validation either, the current
		// constraint is its own proof.
		if currentRow != nil && name == row.Origin &&
			strings.TrimSpace(row.Expression) == currentRow.Expression &&
			sameEnforced(row.Enforced, currentRow.Enforced) {
			continue
		}

		// The condition: the draft's text verbatim (trimmed), no
		// column gate — an unknown column is the database's error to
		// raise at apply, verbatim. The shape gate (balanced
		// parentheses, no comment markers) runs only on what renders:
		// the clause wraps the text in one paren pair, and an early
		// close would splice the rest into the ALTER's clause list.
		expression := strings.TrimSpace(row.Expression)
		if expression == "" {
			return checkPlan{}, planConflict(domain.StructureReasonCheckExpressionEmpty,
				"the check "+name+" has no expression",
				map[string]any{"name": name})
		}
		if !validExpressionText(expression, backslashEscapes) {
			return checkPlan{}, planConflict(domain.StructureReasonValueInvalid,
				"the check "+name+" has an invalid expression: "+expression,
				map[string]any{"name": name, "field": "check_expression", "value": expression})
		}
		// The enforced flag: nil carries the current value; a new
		// constraint without a stage reads ENFORCED — the server's
		// default.
		enforced := currentRow == nil || currentRow.Enforced
		if row.Enforced != nil {
			enforced = *row.Enforced
		}

		if currentRow != nil {
			if name == row.Origin && expression == currentRow.Expression {
				// The isolated enforced flip: the definition carries
				// through unchanged, so the narrow form runs instead
				// of a drop-and-re-add.
				plan.alter = append(plan.alter,
					"ALTER CHECK "+quoteIdent(name)+" "+enforcedWord(enforced))
				continue
			}
			// The definition change drops the constraint it edits —
			// the same name (the drop clause precedes the add) or the
			// rename's origin name.
			plan.drop = append(plan.drop, "DROP CHECK "+quoteIdent(row.Origin))
		}
		plan.add = append(plan.add, checkAddClause(name, expression, enforced))
	}

	// The alters and adds emit in name order (the drop clauses read
	// the current catalog's own name order): a row reorder does not move
	// the statements, so the confirm hash stays stable.
	sort.Strings(plan.alter)
	sort.Strings(plan.add)

	// The schema-scope name gate: check names are unique across every
	// table of the schema, so a new (or renamed) name must not collide
	// with any existing constraint.
	newNames := make([]string, 0, len(draft))
	for _, row := range draft {
		if row.Origin == "" || strings.TrimSpace(row.Name) != row.Origin {
			newNames = append(newNames, strings.TrimSpace(row.Name))
		}
	}
	if len(newNames) > 0 {
		owners, err := conn.schemaCheckOwners(ctx, pooled, schema)
		if err != nil {
			return checkPlan{}, err
		}
		if err := refuseCheckNameCollisions(owners, draft, current, claimed); err != nil {
			return checkPlan{}, err
		}
	}
	return plan, nil
}

// refuseCheckNameCollisions refuses a new (or renamed) name that
// collides with a check constraint the run does not release. A name
// this run frees is available again — the whole-grid drop (an
// unclaimed current constraint) or a rename's origin drop precedes the
// add in the clause order, and a same-name pair is legal for checks
// (unlike foreign keys' 1826). A name a surviving constraint holds
// refuses: the server's own duplicate-name error would land at apply.
func refuseCheckNameCollisions(
	owners map[string]string,
	draft []domain.StructureCheck,
	current []domain.CheckMeta,
	claimed map[string]bool,
) error {
	released := make(map[string]bool, len(current))
	for _, check := range current {
		if !claimed[check.Name] {
			released[check.Name] = true
		}
	}
	for _, row := range draft {
		if row.Origin != "" && strings.TrimSpace(row.Name) != row.Origin {
			released[row.Origin] = true
		}
	}
	for _, row := range draft {
		name := strings.TrimSpace(row.Name)
		if row.Origin != "" && name == row.Origin {
			continue
		}
		if owner, ok := owners[name]; ok && !released[name] {
			return planConflict(domain.StructureReasonCheckNameExists,
				"the check name "+name+" is already used by "+owner,
				map[string]any{"name": name, "table": owner})
		}
	}
	return nil
}

// sameEnforced compares a staged enforced flag against the current one
// (a nil stage carries the current value). The unchanged pre-check's
// three-state comparison.
func sameEnforced(staged *bool, current bool) bool {
	return staged == nil || *staged == current
}

// enforcedWord spells the enforced state the DDL way.
func enforcedWord(enforced bool) string {
	if enforced {
		return "ENFORCED"
	}
	return "NOT ENFORCED"
}

// checkAddClause renders the ADD clause with the enforced state
// spelled out — the plan shows what will run, never a server default.
func checkAddClause(name, expression string, enforced bool) string {
	var clause strings.Builder
	clause.WriteString("ADD CONSTRAINT ")
	clause.WriteString(quoteIdent(name))
	clause.WriteString(" CHECK (")
	clause.WriteString(expression)
	clause.WriteString(")")
	if !enforced {
		clause.WriteString(" NOT ENFORCED")
	}
	return clause.String()
}

// schemaCheckOwners maps every check name of the schema to its owning
// table — the schema-scope uniqueness gate's catalog.
func (conn *Conn) schemaCheckOwners(ctx context.Context, pooled *sql.Conn, schema string) (map[string]string, error) {
	rows, err := pooled.QueryContext(ctx, `
		SELECT constraint_name, table_name FROM information_schema.table_constraints
		WHERE constraint_schema = ? AND constraint_type = 'CHECK'`, schema)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	owners := make(map[string]string)
	for rows.Next() {
		var name, owner string
		if err := rows.Scan(&name, &owner); err != nil {
			return nil, err
		}
		owners[name] = owner
	}
	return owners, rows.Err()
}
