package mysql

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/go-sql-driver/mysql"

	"github.com/ykan821/kingfisher/internal/domain"
)

// columnDefinition is one live column read whole: every attribute a
// full-definition ALTER must re-name to survive. MODIFY drops what it
// does not carry — auto_increment, collation, on-update clauses — so
// the plan reads them all and re-emits them.
type columnDefinition struct {
	Name                 string
	Type                 string // column_type verbatim ("int unsigned", "varchar(50)")
	Nullable             bool
	Comment              string
	Default              *string // column_default verbatim; nil = none
	Extra                string  // "auto_increment", "DEFAULT_GENERATED", "on update CURRENT_TIMESTAMP", ...
	Charset              sql.NullString
	Collation            sql.NullString
	GenerationExpression string
}

// generated reports the server's marker for generated columns (the
// extra text carries "VIRTUAL GENERATED"/"STORED GENERATED"; expression
// defaults report DEFAULT_GENERATED, which is not a generated column).
func (definition *columnDefinition) generated() bool {
	return strings.Contains(definition.Extra, " GENERATED") ||
		definition.Extra == "GENERATED" ||
		definition.GenerationExpression != ""
}

// columnDefinitions reads the table's live columns with every
// definition attribute, in ordinal order. All structure reads and
// writes go through one pinned pool connection: session state (the
// sql_mode the quoting dialect probes) stays consistent from probe to
// render to execution.
func (conn *Conn) columnDefinitions(ctx context.Context, pooled *sql.Conn, schema, table string) ([]columnDefinition, error) {
	rows, err := pooled.QueryContext(ctx, `
		SELECT column_name, column_type, is_nullable, column_comment, column_default,
		       extra, character_set_name, collation_name, generation_expression
		FROM information_schema.columns
		WHERE table_schema = ? AND table_name = ?
		ORDER BY ordinal_position`, schema, table)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	definitions := make([]columnDefinition, 0)
	for rows.Next() {
		var definition columnDefinition
		var nullable string
		var defaultValue sql.NullString
		if err := rows.Scan(&definition.Name, &definition.Type, &nullable, &definition.Comment,
			&defaultValue, &definition.Extra, &definition.Charset, &definition.Collation,
			&definition.GenerationExpression); err != nil {
			return nil, fmt.Errorf("mysql: scan column definition: %w", err)
		}
		definition.Nullable = nullable == "YES"
		if defaultValue.Valid {
			definition.Default = &defaultValue.String
		}
		definitions = append(definitions, definition)
	}
	return definitions, rows.Err()
}

// --- planning ---------------------------------------------------------

// livePrimaryKey reads the PRIMARY index's member columns in order
// (the index list is the authoritative spelling; column_key marks
// only speak membership). Empty = no primary key.
func (conn *Conn) livePrimaryKey(ctx context.Context, pooled *sql.Conn, schema, table string) ([]string, error) {
	rows, err := pooled.QueryContext(ctx, `
		SELECT column_name
		FROM information_schema.statistics
		WHERE table_schema = ? AND table_name = ? AND index_name = 'PRIMARY'
		ORDER BY seq_in_index`, schema, table)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	columns := make([]string, 0, 1)
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, fmt.Errorf("mysql: scan primary key column: %w", err)
		}
		columns = append(columns, name)
	}
	return columns, rows.Err()
}

// pkPlan is the primary-key change the draft asks for, resolved
// against the live key. The draft's marked rows are the intended key
// in draft order; the live key's surviving members — a claimed member
// carries its final name, a dropped member leaves with its column —
// are the key it would replace. Equal member lists need no clause;
// one ALTER carries the key clauses and the column clauses together,
// so placement is the clause order's only concern.
type pkPlan struct {
	drop bool     // a DROP PRIMARY KEY clause is part of the ALTER
	add  []string // the new key's member columns, draft order; nil = no clause
}

// primaryKeyChange resolves the draft's key intent against the live
// key. An auto_increment column must hold a key seat in the target
// definition for as long as it exists — the server refuses the whole
// ALTER otherwise (the 1075 refusal), a locally provable failure.
func primaryKeyChange(live []columnDefinition, livePK []string, draft domain.StructureDraft) (pkPlan, error) {
	claimed := make(map[string]domain.StructureColumn, len(draft.Columns))
	for _, column := range draft.Columns {
		if column.Origin != "" {
			claimed[column.Origin] = column
		}
	}
	surviving := make([]string, 0, len(livePK))
	for _, member := range livePK {
		if row, ok := claimed[member]; ok {
			surviving = append(surviving, strings.TrimSpace(row.Name))
		}
	}
	var add []string
	for _, column := range draft.Columns {
		if column.Primary {
			add = append(add, strings.TrimSpace(column.Name))
		}
	}
	if sameStrings(surviving, add) {
		return pkPlan{}, nil
	}

	member := make(map[string]bool, len(livePK))
	for _, name := range livePK {
		member[name] = true
	}
	for index := range live {
		if !member[live[index].Name] || !strings.Contains(live[index].Extra, "auto_increment") {
			continue
		}
		row, ok := claimed[live[index].Name]
		if !ok {
			continue // the column drops with its key seat
		}
		if !row.Primary {
			return pkPlan{}, planConflict("pk_auto_increment",
				"the auto_increment column must stay a primary-key column: "+live[index].Name,
				map[string]any{"column": live[index].Name})
		}
	}

	drop := len(livePK) > 0 && len(surviving) > 0
	return pkPlan{drop: drop, add: add}, nil
}

func sameStrings(one, other []string) bool {
	if len(one) != len(other) {
		return false
	}
	for index := range one {
		if one[index] != other[index] {
			return false
		}
	}
	return true
}

// structureStep is one planned change before rendering: the draft row
// paired with the live column it edits (nil for an add), plus a seat
// intent when the draft's order differs from the live order — FIRST,
// or AFTER the named column (final names: renames apply first).
type structureStep struct {
	kind          string // domain statement kind
	column        string // display name
	live          *columnDefinition
	draft         domain.StructureColumn
	positionFirst bool
	positionAfter string
}

// precheckSpec is one risk count to run while planning.
type precheckSpec struct {
	kind   string // "rows_over_length" | "null_rows"
	column string // the live column to count against
	limit  int    // rows_over_length: the new width
}

// planConflict/planFailed code their cause: the client renders the
// reason_code's locale entry with the params; detail keeps the plain
// phrasing for logs and unknown-code fallbacks.
func planConflict(reasonCode, detail string, params map[string]any) error {
	if params == nil {
		params = map[string]any{}
	}
	params["reason_code"] = reasonCode
	return domain.NewError(domain.ErrCodeStructurePlanConflict, params, detail)
}

func planFailed(reasonCode, detail string, params map[string]any) error {
	if params == nil {
		params = map[string]any{}
	}
	params["reason_code"] = reasonCode
	return domain.NewError(domain.ErrCodeStructurePlanFailed, params, detail)
}

// PlanStructureChange diffs the draft against the table's live state
// and renders the ALTER statements it would run. The plan is pure
// review: nothing executes here, the risk counts aside. The reads run
// on one pinned pool connection so the session state they see is one
// session's.
func (conn *Conn) PlanStructureChange(ctx context.Context, schema, table string, draft domain.StructureDraft) (domain.StructurePlan, error) {
	pooled, err := conn.db.Conn(ctx)
	if err != nil {
		return domain.StructurePlan{}, conn.wrapQueryError(err)
	}
	defer pooled.Close()
	return conn.planStructure(ctx, pooled, schema, table, draft, true)
}

// planStructure renders the statements; withPrechecks also runs the
// risk COUNTs (the apply path replans without them — the hash covers
// statement text only, and a review's counts are stale by apply time
// anyway).
func (conn *Conn) planStructure(ctx context.Context, pooled *sql.Conn, schema, table string, draft domain.StructureDraft, withPrechecks bool) (domain.StructurePlan, error) {
	backslashEscapes := conn.backslashEscapes(ctx, pooled)
	var tableType, tableComment string
	err := pooled.QueryRowContext(ctx, `
		SELECT table_type, table_comment
		FROM information_schema.tables
		WHERE table_schema = ? AND table_name = ?`, schema, table).
		Scan(&tableType, &tableComment)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.StructurePlan{}, planFailed("table_missing",
			"table not found: "+table, map[string]any{"table": table})
	}
	if err != nil {
		return domain.StructurePlan{}, conn.wrapQueryError(err)
	}
	if tableType != "BASE TABLE" {
		return domain.StructurePlan{}, planFailed("not_base_table",
			"not a base table: "+table, map[string]any{"table": table})
	}

	live, err := conn.columnDefinitions(ctx, pooled, schema, table)
	if err != nil {
		return domain.StructurePlan{}, err
	}
	primaryKey, err := conn.livePrimaryKey(ctx, pooled, schema, table)
	if err != nil {
		return domain.StructurePlan{}, err
	}

	steps, commentValue, err := structureSteps(live, draft, tableComment)
	if err != nil {
		return domain.StructurePlan{}, err
	}
	if err := simulateNameEvolution(steps, live); err != nil {
		return domain.StructurePlan{}, err
	}

	pk, err := primaryKeyChange(live, primaryKey, draft)
	if err != nil {
		return domain.StructurePlan{}, err
	}

	qualified := quoteIdent(schema) + "." + quoteIdent(table)

	// One ALTER carries every clause — the server evaluates them as a
	// whole, so the run either lands complete or not at all (the
	// per-statement run's partial application is gone). Clause order
	// inside the statement is presentation, not semantics.
	clauses := make([]string, 0, len(steps)+3)
	tier := domain.StructureTierInstant
	specs := make([]precheckSpec, 0)
	kind := ""
	for _, step := range steps {
		stepSpecs, stepTier := stepTier(step)
		if tierRank(stepTier) > tierRank(tier) {
			tier = stepTier
		}
		specs = append(specs, stepSpecs...)
		seat := ""
		if step.positionFirst {
			seat = " FIRST"
		} else if step.positionAfter != "" {
			seat = " AFTER " + quoteIdent(step.positionAfter)
		}
		switch step.kind {
		case domain.StructureKindRename:
			clauses = append(clauses, "CHANGE COLUMN "+quoteIdent(step.draft.Origin)+" "+
				quoteIdent(step.draft.Name)+" "+renderColumnDefinition(step.draft, step.live, backslashEscapes)+seat)
		case domain.StructureKindModify:
			clauses = append(clauses, "MODIFY COLUMN "+quoteIdent(step.draft.Name)+" "+
				renderColumnDefinition(step.draft, step.live, backslashEscapes)+seat)
		case domain.StructureKindAdd:
			clauses = append(clauses, "ADD COLUMN "+quoteIdent(step.draft.Name)+" "+
				renderColumnDefinition(step.draft, nil, backslashEscapes)+seat)
		case domain.StructureKindDrop:
			clauses = append(clauses, "DROP COLUMN "+quoteIdent(step.column))
		}
		if kind == "" || (step.kind == domain.StructureKindDrop && kind != domain.StructureKindDrop) {
			// The statement's worst-visible kind: a drop outranks the rest.
			kind = step.kind
		}
	}
	if pk.drop {
		clauses = append(clauses, "DROP PRIMARY KEY")
		if tierRank(tier) < tierRank(domain.StructureTierRebuild) {
			tier = domain.StructureTierRebuild
		}
		if kind == "" {
			kind = domain.StructureKindDrop
		}
	}
	if len(pk.add) > 0 {
		members := make([]string, 0, len(pk.add))
		for _, name := range pk.add {
			members = append(members, quoteIdent(name))
		}
		clauses = append(clauses, "ADD PRIMARY KEY ("+strings.Join(members, ", ")+")")
		if tierRank(tier) < tierRank(domain.StructureTierRebuild) {
			tier = domain.StructureTierRebuild
		}
		if kind == "" {
			kind = domain.StructureKindAdd
		}
	}
	if commentValue != nil {
		clauses = append(clauses, "COMMENT="+quoteString(*commentValue, backslashEscapes))
		if kind == "" {
			kind = domain.StructureKindModify
		}
	}

	statements := make([]domain.StructureStatement, 0, 1)
	if len(clauses) > 0 {
		// The terminating semicolon ships in the statement text: what
		// the bill shows is what the user copies away — runnable as-is.
		head := "ALTER TABLE " + qualified
		body := ""
		if len(clauses) == 1 {
			body = " " + clauses[0]
		} else {
			body = "\n  " + strings.Join(clauses, ",\n  ")
		}
		column := table
		if len(steps) == 1 && commentValue == nil && !pk.drop && len(pk.add) == 0 {
			column = steps[0].column
		}
		statements = append(statements, domain.StructureStatement{
			Kind: kind, Column: column, Sql: head + body + ";", Tier: tier,
		})
	}

	if withPrechecks && tier == domain.StructureTierDataLoss {
		counts, err := conn.runPrechecks(ctx, pooled, qualified, specs)
		if err != nil {
			return domain.StructurePlan{}, err
		}
		if len(counts) > 0 {
			statements[0].Prechecks = counts
		}
	}

	return domain.StructurePlan{
		Statements:  statements,
		WorstTier:   worstTier(statements),
		ConfirmHash: confirmHashOf(statements),
	}, nil
}

// structureSteps matches draft rows to live columns and emits the
// steps in execution order: modifies and renames in ordinal order,
// then adds, then drops. A live column no draft row claims is dropped.
// The second return is the table comment's new value when the draft
// edits it (nil = untouched).
func structureSteps(live []columnDefinition, draft domain.StructureDraft, liveTableComment string) ([]structureStep, *string, error) {
	liveByName := make(map[string]*columnDefinition, len(live))
	claimed := make(map[string]bool, len(draft.Columns))
	modifySteps := make([]structureStep, 0, len(live))
	addSteps := make([]structureStep, 0)
	dropSteps := make([]structureStep, 0)

	for index := range live {
		liveByName[live[index].Name] = &live[index]
	}

	// Seat intents: the draft's order is the intended column order.
	// Over the claimed rows' live indices in draft order, the longest
	// already-sorted subsequence stays put (the fewest statements);
	// every other row takes an explicit seat — FIRST, or AFTER the
	// previous claimed row's final name (renames apply first, and a
	// MODIFY cannot anchor after an add that lands later in the run).
	// An add anchors after the row above it, add or claimed alike —
	// prior adds have already run by then. Dropped columns close ranks
	// without dragging their neighbors.
	liveIndex := make(map[string]int, len(live))
	for index, definition := range live {
		liveIndex[definition.Name] = index
	}
	claimedIndices := make([]int, 0, len(draft.Columns))
	for _, column := range draft.Columns {
		if column.Origin == "" {
			continue
		}
		if index, exists := liveIndex[column.Origin]; exists {
			claimedIndices = append(claimedIndices, index)
		}
	}
	stay := lisStay(claimedIndices)

	prevAnyName := ""    // anchor for an add: the row above, add or claimed
	prevOriginName := "" // anchor for a moving claimed row
	stayPos := 0
	for _, column := range draft.Columns {
		name := strings.TrimSpace(column.Name)
		if name == "" {
			return nil, nil, planConflict("name_empty", "every column needs a name", nil)
		}
		if typeText := strings.TrimSpace(column.Type); typeText != "" && !validTypeText(typeText) {
			return nil, nil, planConflict("type_invalid",
				"type text is not a plain type word: "+typeText, map[string]any{"type": typeText})
		}
		if typeText := strings.TrimSpace(column.Type); typeModifiersInvalid(typeText) {
			return nil, nil, planConflict("modifier_invalid",
				"the UNSIGNED/ZEROFILL modifiers apply to numeric types only: "+typeText,
				map[string]any{"type": typeText})
		}
		if column.Origin == "" {
			if strings.TrimSpace(column.Type) == "" {
				return nil, nil, planConflict("type_missing",
					"new column "+name+" needs a type", map[string]any{"column": name})
			}
			addSteps = append(addSteps, structureStep{
				kind: domain.StructureKindAdd, column: name, draft: column,
				positionFirst: prevAnyName == "", positionAfter: prevAnyName,
			})
			prevAnyName = name
			continue
		}
		definition := liveByName[column.Origin]
		if definition == nil {
			return nil, nil, planConflict("origin_missing",
				"column no longer exists: "+column.Origin, map[string]any{"column": column.Origin})
		}
		if claimed[column.Origin] {
			return nil, nil, planConflict("origin_duplicate",
				"duplicate draft row: "+column.Origin, map[string]any{"column": column.Origin})
		}
		seatMoved := !stay[stayPos]
		stayPos++
		// Generated columns edit like any other: their expression is
		// server-owned text the renderer carries verbatim, the bill is
		// the review. No entry-side refusal.
		claimed[column.Origin] = true
		prevAnyName = name

		fields := changedFields(definition, column)
		if fields.none() && column.Name == definition.Name && !seatMoved {
			prevOriginName = name
			continue
		}
		kind := domain.StructureKindModify
		if column.Name != definition.Name {
			kind = domain.StructureKindRename
		}
		positionFirst, positionAfter := false, ""
		if seatMoved {
			if prevOriginName == "" {
				positionFirst = true
			} else {
				positionAfter = prevOriginName
			}
		}
		modifySteps = append(modifySteps, structureStep{
			kind: kind, column: column.Name, live: definition, draft: column,
			positionFirst: positionFirst, positionAfter: positionAfter,
		})
		prevOriginName = name
	}
	for _, definition := range live {
		if claimed[definition.Name] {
			continue
		}
		dropSteps = append(dropSteps, structureStep{
			kind: domain.StructureKindDrop, column: definition.Name,
		})
	}

	var commentValue *string
	if draft.TableComment != nil && *draft.TableComment != liveTableComment {
		commentValue = draft.TableComment
	}

	steps := make([]structureStep, 0, len(modifySteps)+len(addSteps)+len(dropSteps))
	steps = append(steps, modifySteps...)
	steps = append(steps, addSteps...)
	steps = append(steps, dropSteps...)
	return steps, commentValue, nil
}

// lisStay marks, over a sequence of live indices, the longest strictly
// increasing subsequence — those rows already sit in a mutual order
// the server keeps, so a reseat plan leaves them put (fewest
// statements).
func lisStay(indices []int) []bool {
	stay := make([]bool, len(indices))
	if len(indices) == 0 {
		return stay
	}
	tails := make([]int, 0, len(indices)) // candidate subsequence tails, by position
	prev := make([]int, len(indices))
	for index := range prev {
		prev[index] = -1
	}
	for index, value := range indices {
		low, high := 0, len(tails)
		for low < high {
			mid := (low + high) / 2
			if indices[tails[mid]] < value {
				low = mid + 1
			} else {
				high = mid
			}
		}
		if low > 0 {
			prev[index] = tails[low-1]
		}
		if low < len(tails) {
			tails[low] = index
		} else {
			tails = append(tails, index)
		}
	}
	for walk := tails[len(tails)-1]; walk >= 0; walk = prev[walk] {
		stay[walk] = true
	}
	return stay
}

// changedFields reports which of the edited attributes differ between
// the live column and the draft row. The type comparison normalizes
// spelling (case, inner whitespace) — the rendered statement keeps the
// draft's own text; the default comparison applies the nullable-column
// rule (an explicit "NULL" is the same clause as none).
type structureFields struct {
	name, typ, nullable, defaultClause, comment bool
}

func (fields structureFields) none() bool {
	return !fields.name && !fields.typ && !fields.nullable && !fields.defaultClause && !fields.comment
}

// effectiveNullable is the draft row's nullability as rendered: a
// primary-key column is NOT NULL by the server's own rule, whatever
// the draft's nullable flag says.
func effectiveNullable(draft domain.StructureColumn) bool {
	return draft.Nullable && !draft.Primary
}

func changedFields(live *columnDefinition, draft domain.StructureColumn) structureFields {
	return structureFields{
		name: strings.TrimSpace(draft.Name) != live.Name,
		// An empty type text on a claimed row carries the live type
		// (renderColumnDefinition's own rule) — it is not an edit.
		typ: strings.TrimSpace(draft.Type) != "" &&
			normalizeTypeText(draft.Type) != normalizeTypeText(live.Type),
		nullable:      effectiveNullable(draft) != live.Nullable,
		defaultClause: !defaultEqual(live.Default, live.Nullable, draft.Default, draft.Nullable),
		comment:       draft.Comment != live.Comment,
	}
}

// simulateNameEvolution walks the steps in execution order against the
// live name set, catching collisions the server would reject mid-run
// (a rename onto a live name, an add onto a name a drop has not
// reached yet — the honest answer there is a two-step edit).
func simulateNameEvolution(steps []structureStep, live []columnDefinition) error {
	names := make(map[string]bool, len(live))
	for _, definition := range live {
		names[definition.Name] = true
	}
	for _, step := range steps {
		switch step.kind {
		case domain.StructureKindRename:
			if !names[step.draft.Origin] {
				return planConflict("origin_missing",
					"column no longer exists: "+step.draft.Origin, map[string]any{"column": step.draft.Origin})
			}
			if step.draft.Name != step.draft.Origin && names[step.draft.Name] {
				return planConflict("rename_collision",
					"renamed column collides with an existing one: "+step.draft.Name,
					map[string]any{"column": step.draft.Name})
			}
			delete(names, step.draft.Origin)
			names[step.draft.Name] = true
		case domain.StructureKindAdd:
			if names[step.draft.Name] {
				return planConflict("name_exists",
					"column already exists: "+step.draft.Name, map[string]any{"column": step.draft.Name})
			}
			names[step.draft.Name] = true
		case domain.StructureKindDrop:
			delete(names, step.column)
		}
	}
	return nil
}

// --- rendering --------------------------------------------------------

// renderColumnDefinition rebuilds one column's full definition from
// the draft row, in the attribute order SHOW CREATE TABLE uses (the
// server's own spelling of a column: charset and collation hug the
// type, comment rides last). Attributes the draft does not edit carry
// over from the live column (nil on an add): auto_increment, the
// on-update clause, the character set and collation. That carry-over
// is the point of full-definition rendering — a MODIFY naming only
// the edited fields silently resets the rest.
func renderColumnDefinition(draft domain.StructureColumn, live *columnDefinition, backslashEscapes bool) string {
	typeText := strings.TrimSpace(draft.Type)
	if typeText == "" && live != nil {
		typeText = live.Type
	}
	parts := []string{typeText}
	if live != nil && live.Collation.Valid && isStringTypeName(typeText) {
		parts = append(parts, "CHARACTER SET "+live.Charset.String,
			"COLLATE "+live.Collation.String)
	}
	if live != nil && live.generated() {
		// A generated column's expression is server-owned text; carry
		// it verbatim (the server's own spelling, backticks and all) —
		// a MODIFY without the AS clause silently turns the column
		// plain. NOT NULL follows the storage keyword (SHOW CREATE's
		// own order).
		parts = append(parts, "GENERATED ALWAYS AS "+live.GenerationExpression)
		if strings.Contains(live.Extra, "STORED") {
			parts = append(parts, "STORED")
		} else {
			parts = append(parts, "VIRTUAL")
		}
	}
	if draft.Nullable && !draft.Primary {
		parts = append(parts, "NULL")
	} else {
		parts = append(parts, "NOT NULL")
	}

	defaultValue := draft.Default
	generated := false
	if live != nil && defaultEqual(live.Default, live.Nullable, draft.Default, draft.Nullable) {
		// Unchanged: carry the live clause verbatim — an expression
		// default must not re-render as a quoted literal.
		defaultValue = live.Default
		generated = strings.Contains(live.Extra, "DEFAULT_GENERATED")
	}
	// A NOT NULL render (a primary member's fold included) cannot
	// carry a NULL default — the server drops the clause itself when
	// it forces NOT NULL; emitting it would refuse the whole statement.
	if defaultValue != nil && *defaultValue == "NULL" && !(draft.Nullable && !draft.Primary) {
		defaultValue = nil
	}
	if clause := renderDefaultClause(defaultValue, generated, backslashEscapes); clause != "" {
		parts = append(parts, clause)
	}

	if live != nil {
		if strings.Contains(live.Extra, "auto_increment") {
			parts = append(parts, "AUTO_INCREMENT")
		}
		if marker := strings.Index(live.Extra, "on update"); marker >= 0 {
			parts = append(parts, live.Extra[marker:])
		}
	}
	if draft.Comment != "" {
		parts = append(parts, "COMMENT "+quoteString(draft.Comment, backslashEscapes))
	}
	// Invisibility rides after the comment, the SHOW CREATE TABLE
	// order — a plain MODIFY without it would flip the column visible.
	if live != nil && strings.Contains(live.Extra, "INVISIBLE") {
		parts = append(parts, "INVISIBLE")
	}
	return strings.Join(parts, " ")
}

// renderDefaultClause renders a default value onto its clause. Server
// words (CURRENT_TIMESTAMP and friends) and numerics pass through; an
// explicitly spelled "NULL" is the NULL default; everything else
// renders as a quoted literal — wrong for a raw expression, but wrong
// visibly: the bill reviews the text before the server judges it.
func renderDefaultClause(value *string, generated bool, backslashEscapes bool) string {
	if value == nil {
		return ""
	}
	text := *value
	if generated {
		return "DEFAULT " + text
	}
	if text == "NULL" {
		return "DEFAULT NULL"
	}
	if defaultWordPattern.MatchString(text) || numericPattern.MatchString(text) {
		return "DEFAULT " + text
	}
	return "DEFAULT " + quoteString(text, backslashEscapes)
}

var (
	defaultWordPattern = regexp.MustCompile(`(?i)^(CURRENT_TIMESTAMP|NOW|LOCALTIME|LOCALTIMESTAMP)(\(\d*\))?$`)
	numericPattern     = regexp.MustCompile(`^-?\d+(\.\d+)?$`)
)

// defaultEqual compares a live clause with the draft's three-state
// value under the nullable-column rule: an explicit "NULL" and no
// clause at all are the same default on a nullable column (servers
// report both spellings).
func defaultEqual(live *string, liveNullable bool, draftValue *string, draftNullable bool) bool {
	liveNorm := live
	if liveNullable && live != nil && *live == "NULL" {
		liveNorm = nil
	}
	draftNorm := draftValue
	if draftNullable && draftValue != nil && *draftValue == "NULL" {
		draftNorm = nil
	}
	if liveNorm == nil || draftNorm == nil {
		return liveNorm == nil && draftNorm == nil
	}
	return *liveNorm == *draftNorm
}

// normalizeTypeText folds a type's spelling for comparison: lowercase
// with whitespace dropped outside quoted values ("VARCHAR ( 20 )"
// equals "varchar(20)"; enum('a b') and enum('ab') stay different —
// dropping an inner space would silently swallow the edit). The
// draft's own text still renders.
func normalizeTypeText(text string) string {
	var folded strings.Builder
	lowered := strings.ToLower(text)
	inQuote := false
	for index := 0; index < len(lowered); index++ {
		ch := lowered[index]
		if inQuote {
			folded.WriteByte(ch)
			if ch == '\'' {
				if index+1 < len(lowered) && lowered[index+1] == '\'' {
					index++
					folded.WriteByte('\'')
				} else {
					inQuote = false
				}
			}
			continue
		}
		switch ch {
		case '\'':
			inQuote = true
			folded.WriteByte(ch)
		case ' ', '\t', '\n', '\r':
		default:
			folded.WriteByte(ch)
		}
	}
	return folded.String()
}

// stringTypePrefixes are the type families a character set and
// collation may attach to.
var stringTypePrefixes = []string{"char", "varchar", "text", "enum", "set"}

func isStringTypeName(typeText string) bool {
	folded := normalizeTypeText(typeText)
	for _, prefix := range stringTypePrefixes {
		if strings.HasPrefix(folded, prefix) {
			return true
		}
	}
	return false
}

// quoteString renders a string literal for DDL: the quote always
// doubles, and so does the backslash when the session's sql_mode
// treats it as an escape (the MySQL default; NO_BACKSLASH_ESCAPES
// servers read a doubled one literally). Quoting must match the
// server's dialect or a Windows-style comment corrupts silently.
func quoteString(value string, backslashEscapes bool) string {
	escaped := strings.ReplaceAll(value, "'", "''")
	if backslashEscapes {
		escaped = strings.ReplaceAll(escaped, `\`, `\\`)
	}
	return "'" + escaped + "'"
}

// backslashEscapes reports whether the session's sql_mode treats a
// backslash as an escape inside literals. The probe runs on the pinned
// structure connection (its dialect is the statement's dialect); a
// failed probe falls back to the default dialect.
func (conn *Conn) backslashEscapes(ctx context.Context, pooled *sql.Conn) bool {
	var mode string
	if err := pooled.QueryRowContext(ctx, "SELECT @@sql_mode").Scan(&mode); err != nil {
		return true
	}
	return !strings.Contains(strings.ToUpper(mode), "NO_BACKSLASH_ESCAPES")
}

// validTypeText accepts a plain type word: letters and spaces outside
// at most one parameter group, and inside it digits, commas, dots, and
// quoted values — enum('a','b') is a type; a clause separator, a
// comment marker, or a statement break is not. Type text lands in DDL
// verbatim, and a comma there is a second ALTER clause in disguise.
func validTypeText(text string) bool {
	depth := 0
	inQuote := false
	for index := 0; index < len(text); index++ {
		ch := text[index]
		if inQuote {
			if ch == '\'' {
				if index+1 < len(text) && text[index+1] == '\'' {
					index++
				} else {
					inQuote = false
				}
			}
			continue
		}
		switch ch {
		case '\'':
			if depth == 0 {
				return false
			}
			inQuote = true
		case '(':
			if depth > 0 {
				return false
			}
			depth = 1
		case ')':
			if depth != 1 {
				return false
			}
			depth = 0
		default:
			if depth == 0 {
				if !isTypeWordByte(ch) {
					return false
				}
			} else if !isTypeParamByte(ch) {
				return false
			}
		}
	}
	return depth == 0 && !inQuote
}

func isTypeWordByte(ch byte) bool {
	return ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || ch == ' '
}

func isTypeParamByte(ch byte) bool {
	return ch >= '0' && ch <= '9' || ch == ',' || ch == '.' || ch == ' '
}

// numericTypeFamilies are the families UNSIGNED and ZEROFILL apply to.
var numericTypeFamilies = map[string]bool{
	"tinyint": true, "smallint": true, "mediumint": true, "int": true, "integer": true,
	"bigint": true, "decimal": true, "numeric": true, "float": true, "double": true, "real": true,
}

// typeModifiersInvalid reports a type text carrying UNSIGNED/ZEROFILL
// outside the numeric families: the server rejects the whole ALTER, a
// locally provable failure the plan refuses up front. Parameters hide
// inside parentheses (quote-aware), the modifiers live outside them.
func typeModifiersInvalid(typeText string) bool {
	var outside strings.Builder
	depth := 0
	inQuote := false
	lowered := strings.ToLower(typeText)
	for index := 0; index < len(lowered); index++ {
		ch := lowered[index]
		if inQuote {
			if ch == '\'' {
				if index+1 < len(lowered) && lowered[index+1] == '\'' {
					index++
				} else {
					inQuote = false
				}
			}
			continue
		}
		switch ch {
		case '\'':
			if depth > 0 {
				inQuote = true
			}
		case '(':
			depth++
		case ')':
			depth--
		default:
			if depth == 0 {
				outside.WriteByte(ch)
			}
		}
	}
	words := strings.Fields(outside.String())
	if len(words) == 0 {
		return false
	}
	family := words[0]
	for _, word := range words[1:] {
		if (word == "unsigned" || word == "zerofill") && !numericTypeFamilies[family] {
			return true
		}
	}
	return false
}

// --- tiers and prechecks ----------------------------------------------

// integerWidths ranks the integer families by width; a move to a
// narrower family can lose data.
var integerWidths = map[string]int{
	"tinyint": 1, "smallint": 2, "mediumint": 3, "int": 4, "integer": 4, "bigint": 5,
}

var (
	varcharPattern  = regexp.MustCompile(`^(varchar|char)\s*\(\s*(\d+)\s*\)`)
	decimalPattern  = regexp.MustCompile(`^(decimal|numeric)\s*\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\)`)
	kindPattern     = regexp.MustCompile(`^[a-z]+`)
	enumSetFamilies = map[string]bool{"enum": true, "set": true}
)

// stepTier grades one step's worst consequence and lists the risk
// counts that justify it. Narrowings and NOT NULL tightenings lose
// data; type text changes and default changes rebuild; comments,
// renames, and tail adds with a default stay metadata-only.
func stepTier(step structureStep) ([]precheckSpec, string) {
	switch step.kind {
	case domain.StructureKindDrop:
		return nil, domain.StructureTierDataLoss
	case domain.StructureKindAdd:
		if effectiveNullable(step.draft) || step.draft.Default != nil {
			return nil, domain.StructureTierInstant
		}
		// NOT NULL without a default backfills existing rows.
		return nil, domain.StructureTierDataLoss
	}

	live := step.live
	fields := changedFields(live, step.draft)
	if fields.none() {
		// A pure seat move: same definition under a new seat — the
		// server rebuilds the table to reorder columns.
		if step.positionFirst || step.positionAfter != "" {
			return nil, domain.StructureTierRebuild
		}
		return nil, domain.StructureTierInstant
	}

	specs := []precheckSpec{}
	tier := domain.StructureTierInstant
	if fields.typ {
		if limit, narrow, trackable := narrowing(live.Type, step.draft.Type); narrow {
			tier = maxTier(tier, domain.StructureTierDataLoss)
			if trackable {
				specs = append(specs, precheckSpec{kind: "rows_over_length", column: live.Name, limit: limit})
			}
		} else {
			tier = maxTier(tier, domain.StructureTierRebuild)
		}
	}
	if fields.nullable {
		// The render's nullability (a primary member folds NOT NULL) is
		// what tightens — the raw flag would miss a key mark's fold.
		if !live.Nullable && effectiveNullable(step.draft) {
			tier = maxTier(tier, domain.StructureTierRebuild)
		} else if live.Nullable && !effectiveNullable(step.draft) {
			tier = maxTier(tier, domain.StructureTierDataLoss)
			specs = append(specs, precheckSpec{kind: "null_rows", column: live.Name})
		}
	}
	if fields.defaultClause {
		tier = maxTier(tier, domain.StructureTierRebuild)
	}
	// Any reseat rides along at rebuild cost, whatever else changed.
	if step.positionFirst || step.positionAfter != "" {
		tier = maxTier(tier, domain.StructureTierRebuild)
	}
	return specs, tier
}

// narrowing reports whether the new type text narrows the old one in
// a way that can lose data, and whether the loss is countable (a
// shorter varchar/char width; the rest has no cheap count). The
// classifier proves the known-safe widenings — a grown varchar limit,
// an integer family moving up — and grades everything it cannot prove
// safe as a narrowing: cross-family moves, a dropped unsigned,
// precision edits on the time types. A non-strict server truncates
// silently what a strict one rejects, so the bill must not promise
// these safe.
func narrowing(oldText, newText string) (limit int, narrow, trackable bool) {
	oldType, newType := normalizeTypeText(oldText), normalizeTypeText(newText)
	oldKind, newKind := typeKind(oldType), typeKind(newType)

	if oldKind == newKind && varcharPattern.MatchString(oldType) && varcharPattern.MatchString(newType) {
		oldWidth, _ := strconv.Atoi(varcharPattern.FindStringSubmatch(oldType)[2])
		newWidth, _ := strconv.Atoi(varcharPattern.FindStringSubmatch(newType)[2])
		if newWidth < oldWidth {
			return newWidth, true, true
		}
		return 0, false, false
	}
	// decimal and numeric are one family under two spellings. A smaller
	// scale loses the digits after the point even at full precision —
	// strict mode rounds them away without an error.
	if decimalPattern.MatchString(oldType) && decimalPattern.MatchString(newType) {
		oldParts := decimalPattern.FindStringSubmatch(oldType)
		newParts := decimalPattern.FindStringSubmatch(newType)
		if atoiOr0(newParts[2]) < atoiOr0(oldParts[2]) || atoiOr0(newParts[3]) < atoiOr0(oldParts[3]) {
			return 0, true, false
		}
		return 0, false, false
	}
	if oldKind == newKind && enumSetFamilies[oldKind] {
		return 0, oldType != newType, false
	}
	// A dropped unsigned halves the value range within any family.
	if strings.HasSuffix(oldType, "unsigned") && !strings.HasSuffix(newType, "unsigned") {
		return 0, true, false
	}
	// Integer families rank across words: bigint to int loses width.
	oldWidth, oldOK := integerWidths[oldKind]
	newWidth, newOK := integerWidths[newKind]
	if oldOK && newOK {
		return 0, newWidth < oldWidth, false
	}
	return 0, true, false
}

func atoiOr0(text string) int {
	value, _ := strconv.Atoi(text)
	return value
}

func typeKind(typeText string) string {
	return kindPattern.FindString(typeText)
}

func maxTier(one, other string) string {
	if tierRank(one) >= tierRank(other) {
		return one
	}
	return other
}

func tierRank(tier string) int {
	switch tier {
	case domain.StructureTierDataLoss:
		return 2
	case domain.StructureTierRebuild:
		return 1
	default:
		return 0
	}
}

func worstTier(statements []domain.StructureStatement) string {
	worst := domain.StructureTierInstant
	for _, statement := range statements {
		worst = maxTier(worst, statement.Tier)
	}
	return worst
}

func confirmHashOf(statements []domain.StructureStatement) string {
	sqls := make([]string, len(statements))
	for index := range statements {
		sqls[index] = statements[index].Sql
	}
	return domain.ConfirmHash(sqls)
}

// runPrechecks executes one statement's risk counts. Each is a full
// scan the user asked for by planning the change.
func (conn *Conn) runPrechecks(ctx context.Context, pooled *sql.Conn, qualified string, specs []precheckSpec) ([]domain.StructurePrecheck, error) {
	counts := make([]domain.StructurePrecheck, 0, len(specs))
	for _, spec := range specs {
		query := ""
		args := []any{}
		switch spec.kind {
		case "rows_over_length":
			query = "SELECT COUNT(*) FROM " + qualified + " WHERE CHAR_LENGTH(" + quoteIdent(spec.column) + ") > ?"
			args = append(args, spec.limit)
		case "null_rows":
			query = "SELECT COUNT(*) FROM " + qualified + " WHERE " + quoteIdent(spec.column) + " IS NULL"
		}
		var count int64
		if err := pooled.QueryRowContext(ctx, query, args...).Scan(&count); err != nil {
			if errors.Is(err, context.Canceled) {
				return nil, err
			}
			return nil, conn.wrapQueryError(err)
		}
		counts = append(counts, domain.StructurePrecheck{Kind: spec.kind, Count: count})
	}
	return counts, nil
}

// --- applying ---------------------------------------------------------

// ApplyStructureChange replans the draft against the live table,
// refuses a hash that no longer matches the reviewed plan, then runs
// the statements one by one — replan and execution on one pinned pool
// connection. A read-only connection refuses up front: the server-side
// transaction_read_only switch does not cover DDL (implicit commit
// runs outside it), so the client gate is the only DDL line. The
// first failure stops the run; applied statements stay applied — DDL
// commits implicitly, there is no rollback to offer, and the report
// says exactly how far it reached.
func (conn *Conn) ApplyStructureChange(ctx context.Context, schema, table string, draft domain.StructureDraft, confirmHash string) (domain.StructureApplyResult, error) {
	if conn.readOnly {
		return domain.StructureApplyResult{}, domain.NewError(domain.ErrCodeConnReadOnly,
			map[string]any{"host": conn.host, "port": conn.port}, "")
	}
	pooled, err := conn.db.Conn(ctx)
	if err != nil {
		return domain.StructureApplyResult{}, conn.wrapQueryError(err)
	}
	defer pooled.Close()

	plan, err := conn.planStructure(ctx, pooled, schema, table, draft, false)
	if err != nil {
		return domain.StructureApplyResult{}, err
	}
	if plan.ConfirmHash != confirmHash {
		return domain.StructureApplyResult{}, domain.NewError(domain.ErrCodeStructureDrifted, nil, "")
	}

	result := domain.StructureApplyResult{
		Statuses: make([]domain.StructureStatementStatus, len(plan.Statements)),
	}
	for index, statement := range plan.Statements {
		if _, err := pooled.ExecContext(ctx, statement.Sql); err != nil {
			if errors.Is(err, context.Canceled) {
				// The transport maps this to query.cancelled; the live
				// table is the record of how far the run reached.
				return domain.StructureApplyResult{}, err
			}
			result.Statuses[index] = domain.StructureStatementStatus{
				Index: index, Status: domain.StructureStatusFailed,
				Error: statementError(fmt.Sprintf("statement[%d]", index), err),
			}
			for skipped := index + 1; skipped < len(plan.Statements); skipped++ {
				result.Statuses[skipped] = domain.StructureStatementStatus{
					Index: skipped, Status: domain.StructureStatusSkipped,
				}
			}
			return result, nil
		}
		result.Statuses[index] = domain.StructureStatementStatus{
			Index: index, Status: domain.StructureStatusApplied,
		}
		result.Applied++
	}
	return result, nil
}

// statementError shapes one failed statement's error like the edit
// channel's apply failures: the raw reason and the protocol error
// code, which survives server localization.
func statementError(where string, err error) *domain.Error {
	params := map[string]any{"reason": err.Error(), "where": where}
	var mysqlErr *mysql.MySQLError
	if errors.As(err, &mysqlErr) {
		params["err_code"] = mysqlErr.Number
	}
	return domain.NewError(domain.ErrCodeQueryApplyFailed, params, "")
}
