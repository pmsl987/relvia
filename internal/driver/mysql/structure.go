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
// definition attribute, in ordinal order.
func (conn *Conn) columnDefinitions(ctx context.Context, schema, table string) ([]columnDefinition, error) {
	rows, err := conn.db.QueryContext(ctx, `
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
// review: nothing executes here, the risk counts aside.
func (conn *Conn) PlanStructureChange(ctx context.Context, schema, table string, draft domain.StructureDraft) (domain.StructurePlan, error) {
	return conn.planStructure(ctx, schema, table, draft, true)
}

// planStructure renders the statements; withPrechecks also runs the
// risk COUNTs (the apply path replans without them — the hash covers
// statement text only, and a review's counts are stale by apply time
// anyway).
func (conn *Conn) planStructure(ctx context.Context, schema, table string, draft domain.StructureDraft, withPrechecks bool) (domain.StructurePlan, error) {
	backslashEscapes := conn.backslashEscapes(ctx)
	var tableType, tableComment string
	err := conn.db.QueryRowContext(ctx, `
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

	live, err := conn.columnDefinitions(ctx, schema, table)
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

	qualified := quoteIdent(schema) + "." + quoteIdent(table)
	statements := make([]domain.StructureStatement, 0, len(steps)+1)
	prechecks := make([][]precheckSpec, 0, len(steps))
	for _, step := range steps {
		specs, tier := stepTier(step)
		seat := ""
		if step.positionFirst {
			seat = " FIRST"
		} else if step.positionAfter != "" {
			seat = " AFTER " + quoteIdent(step.positionAfter)
		}
		sqlText := ""
		switch step.kind {
		case domain.StructureKindRename:
			sqlText = "ALTER TABLE " + qualified + " CHANGE COLUMN " +
				quoteIdent(step.draft.Origin) + " " + quoteIdent(step.draft.Name) + " " +
				renderColumnDefinition(step.draft, step.live, backslashEscapes) + seat
		case domain.StructureKindModify:
			sqlText = "ALTER TABLE " + qualified + " MODIFY COLUMN " +
				quoteIdent(step.draft.Name) + " " + renderColumnDefinition(step.draft, step.live, backslashEscapes) + seat
		case domain.StructureKindAdd:
			sqlText = "ALTER TABLE " + qualified + " ADD COLUMN " +
				quoteIdent(step.draft.Name) + " " + renderColumnDefinition(step.draft, nil, backslashEscapes) + seat
		case domain.StructureKindDrop:
			sqlText = "ALTER TABLE " + qualified + " DROP COLUMN " + quoteIdent(step.column)
		}
		if specs == nil {
			specs = []precheckSpec{}
		}
		// The terminating semicolon ships in the statement text: what
		// the bill shows is what the user copies away — runnable as-is.
		statements = append(statements, domain.StructureStatement{
			Kind: step.kind, Column: step.column, Sql: sqlText + ";", Tier: tier,
		})
		prechecks = append(prechecks, specs)
	}
	if commentValue != nil {
		statements = append(statements, domain.StructureStatement{
			Kind:   domain.StructureKindModify,
			Column: table,
			Sql:    "ALTER TABLE " + qualified + " COMMENT=" + quoteString(*commentValue, backslashEscapes) + ";",
			Tier:   domain.StructureTierInstant,
		})
		prechecks = append(prechecks, []precheckSpec{})
	}

	if withPrechecks {
		for index := range statements {
			if statements[index].Tier != domain.StructureTierDataLoss {
				continue
			}
			counts, err := conn.runPrechecks(ctx, qualified, prechecks[index])
			if err != nil {
				return domain.StructurePlan{}, err
			}
			if len(counts) > 0 {
				statements[index].Prechecks = counts
			}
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

func changedFields(live *columnDefinition, draft domain.StructureColumn) structureFields {
	return structureFields{
		name:          strings.TrimSpace(draft.Name) != live.Name,
		typ:           normalizeTypeText(draft.Type) != normalizeTypeText(live.Type),
		nullable:      draft.Nullable != live.Nullable,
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
	if draft.Nullable {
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
// backslash as an escape inside literals. The plan reads it once per
// call; a failed probe falls back to the default dialect.
func (conn *Conn) backslashEscapes(ctx context.Context) bool {
	var mode string
	if err := conn.db.QueryRowContext(ctx, "SELECT @@sql_mode").Scan(&mode); err != nil {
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
		if step.draft.Nullable || step.draft.Default != nil {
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
		if !live.Nullable && step.draft.Nullable {
			tier = maxTier(tier, domain.StructureTierRebuild)
		} else if live.Nullable && !step.draft.Nullable {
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
func (conn *Conn) runPrechecks(ctx context.Context, qualified string, specs []precheckSpec) ([]domain.StructurePrecheck, error) {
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
		if err := conn.db.QueryRowContext(ctx, query, args...).Scan(&count); err != nil {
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
// the statements one by one. The first failure stops the run; applied
// statements stay applied — DDL commits implicitly, there is no
// rollback to offer, and the report says exactly how far it reached.
func (conn *Conn) ApplyStructureChange(ctx context.Context, schema, table string, draft domain.StructureDraft, confirmHash string) (domain.StructureApplyResult, error) {
	plan, err := conn.planStructure(ctx, schema, table, draft, false)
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
		if _, err := conn.db.ExecContext(ctx, statement.Sql); err != nil {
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
