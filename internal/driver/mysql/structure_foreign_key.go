package mysql

// The foreign keys section's plan: the draft's constraint rows resolve
// against the current aggregates, and MySQL's missing ALTER FOREIGN KEY
// means every change renders a DROP+ADD pair. Clause order follows
// semantics: the DROP FOREIGN KEY clauses run before column and index
// drops, the ADD FOREIGN KEY clauses last — an added constraint may
// reference columns and indexes the same ALTER creates.

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"

	"github.com/ykan821/relvia/internal/domain"
)

// foreignKeyPlan carries the section's clauses in the mandated order:
// drops before the column/index drops, adds after everything else.
type foreignKeyPlan struct {
	drop []string
	add  []string
}

func (plan foreignKeyPlan) empty() bool {
	return len(plan.drop) == 0 && len(plan.add) == 0
}

// actionValues are the staged referential actions the wire accepts,
// mapped to the DDL words. SET DEFAULT is absent: InnoDB and MariaDB
// refuse it, so the value can never appear on a current table.
var actionValues = map[string]string{
	"restrict":  "RESTRICT",
	"cascade":   "CASCADE",
	"set null":  "SET NULL",
	"no action": "NO ACTION",
}

// sameAction treats the server's synonym pair as one: NO ACTION and
// RESTRICT are one InnoDB behavior spelled two ways. Comparison only
// — the rendered clause and the display keep the server's own word.
func sameAction(current, staged string) bool {
	if current == staged {
		return true
	}
	return (current == "NO ACTION" && staged == "RESTRICT") ||
		(current == "RESTRICT" && staged == "NO ACTION")
}

// foreignKeyEngines are the engines that actually store foreign keys;
// elsewhere the parser accepts the clause and stores nothing — the
// statement succeeds and the constraint is gone on the next read.
// The database stays silent here, so the plan speaks.
var foreignKeyEngines = map[string]bool{"INNODB": true, "NDB": true}

// foreignKeyDefinitions reads the table's current foreign key aggregates.
// A read failure fails its caller whole — an empty set must never read
// as "no foreign keys" downstream.
func (conn *Conn) foreignKeyDefinitions(ctx context.Context, exec catalogExecutor, schema, table string) ([]domain.ForeignKeyMeta, error) {
	rows, err := exec.QueryContext(ctx, `
		SELECT kcu.constraint_name, kcu.column_name,
		       rc.referenced_table_name, kcu.referenced_column_name,
		       rc.update_rule, rc.delete_rule
		FROM information_schema.key_column_usage kcu
		JOIN information_schema.referential_constraints rc
		  ON kcu.constraint_schema = rc.constraint_schema
		 AND kcu.constraint_name = rc.constraint_name
		WHERE kcu.table_schema = ? AND kcu.table_name = ?
		  AND kcu.referenced_table_name IS NOT NULL
		ORDER BY kcu.constraint_name, kcu.ordinal_position`, schema, table)
	if err != nil {
		return nil, conn.wrapQueryError(err)
	}
	defer rows.Close()

	constraints := make([]domain.ForeignKeyMeta, 0, 2)
	for rows.Next() {
		var name, refTable, refColumn, onUpdate, onDelete string
		var column string
		if err := rows.Scan(&name, &column, &refTable, &refColumn, &onUpdate, &onDelete); err != nil {
			return nil, fmt.Errorf("mysql: scan foreign key constraint: %w", err)
		}
		if len(constraints) == 0 || constraints[len(constraints)-1].Name != name {
			constraints = append(constraints, domain.ForeignKeyMeta{
				Name:       name,
				Columns:    []string{column},
				RefTable:   refTable,
				RefColumns: []string{refColumn},
				OnUpdate:   onUpdate,
				OnDelete:   onDelete,
			})
			continue
		}
		constraint := &constraints[len(constraints)-1]
		constraint.Columns = append(constraint.Columns, column)
		constraint.RefColumns = append(constraint.RefColumns, refColumn)
	}
	if err := rows.Err(); err != nil {
		return nil, conn.wrapQueryError(err)
	}
	return constraints, nil
}

// foreignKeyChanges resolves the draft's constraint rows against the
// current aggregates. Whole-grid semantics: a current constraint no draft
// row claims is dropped; a claimed row whose effective definition
// changed renders a DROP+ADD pair (MySQL has no ALTER FOREIGN KEY).
// Column renames project through both column lists of a
// self-referencing constraint; a dropped column refuses when a
// surviving constraint still references it — dropping the constraint
// is the user's own verb, not a side effect of the column's.
func (conn *Conn) foreignKeyChanges(
	ctx context.Context,
	pooled *sql.Conn,
	schema, table, engine string,
	current []domain.ForeignKeyMeta,
	currentColumns []columnDefinition,
	draft []domain.StructureForeignKey,
	steps []structureStep,
) (foreignKeyPlan, error) {
	// A nil draft carries no foreign key edits at all (the field's
	// absent form); a non-nil slice is the target set, empty included.
	// The nil path also skips the local gates on purpose: a draft that
	// edits no constraints cannot collide, and a dropped column a current
	// constraint still holds is the database's own error to raise
	// (error 1826, verbatim) — the plan does not speak for a grid the
	// user never touched.
	if draft == nil {
		return foreignKeyPlan{}, nil
	}
	if len(draft) == 0 && len(current) == 0 {
		return foreignKeyPlan{}, nil
	}

	// The columns grid's edits: renames pass through constraint
	// definitions the way the server would, drops are final names.
	renameMap := make(map[string]string, len(steps))
	dropped := make(map[string]bool, len(steps))
	for _, step := range steps {
		switch step.kind {
		case domain.StructureKindRename:
			renameMap[step.draft.Origin] = strings.TrimSpace(step.draft.Name)
		case domain.StructureKindDrop:
			dropped[step.column] = true
		}
	}
	currentColumnNames := make(map[string]bool, len(currentColumns))
	for _, column := range currentColumns {
		currentColumnNames[column.Name] = true
	}
	for _, final := range renameMap {
		currentColumnNames[final] = true
	}
	for _, step := range steps {
		if step.kind == domain.StructureKindDrop {
			delete(currentColumnNames, step.column)
		}
	}

	// The engine gate (only ADDs can reach here — the storing engines
	// hold every current constraint).
	if !foreignKeyEngines[strings.ToUpper(engine)] {
		for _, row := range draft {
			return foreignKeyPlan{}, planConflict(domain.StructureReasonEngineUnsupported,
				"the "+engine+" engine does not store foreign keys: "+strings.TrimSpace(row.Name),
				map[string]any{"engine": engine, "name": strings.TrimSpace(row.Name)})
		}
	}

	currentByName := make(map[string]*domain.ForeignKeyMeta, len(current))
	for index := range current {
		currentByName[current[index].Name] = &current[index]
	}
	claimed := make(map[string]bool, len(draft))
	for _, row := range draft {
		if row.Origin != "" {
			claimed[row.Origin] = true
		}
	}

	plan := foreignKeyPlan{}
	// Whole-grid drops: a current constraint no draft row claims. A
	// claimed-and-changed constraint drops further down, with its
	// redefinition — MySQL has no ALTER FOREIGN KEY, so every change
	// is a DROP+ADD pair.
	for _, constraint := range current {
		if !claimed[constraint.Name] {
			plan.drop = append(plan.drop, "DROP FOREIGN KEY "+quoteIdent(constraint.Name))
		}
	}

	// The constraints the draft redefines: they drop with their pair
	// (collected as the rows classify).
	changedOrigins := make(map[string]bool, len(draft))

	seen := make(map[string]bool, len(draft))
	for _, row := range draft {
		name := strings.TrimSpace(row.Name)
		if name == "" {
			return foreignKeyPlan{}, planConflict(domain.StructureReasonConstraintNameEmpty,
				"constraint name is empty", nil)
		}
		if seen[name] {
			return foreignKeyPlan{}, planConflict(domain.StructureReasonConstraintNameExists,
				"duplicate constraint name in the draft: "+name,
				map[string]any{"name": name})
		}
		seen[name] = true

		// A stale origin — the current constraint the row claims to edit
		// is gone (dropped by another session since the load) — refuses
		// instead of silently rebuilding it as a new constraint.
		if row.Origin != "" && currentByName[row.Origin] == nil {
			return foreignKeyPlan{}, planConflict(domain.StructureReasonConstraintOriginMissing,
				"the constraint "+row.Origin+" no longer exists: the table may have been altered by another session; refresh and retry",
				map[string]any{"name": row.Origin})
		}
		currentRow := currentByName[row.Origin]

		// The unchanged check runs first, on the raw spellings
		// projected (the server matches pre-rename names and rewrites):
		// a row the server rewrites for free renders no clauses — and
		// no validation either, the current constraint is its own proof.
		// A column a surviving unchanged constraint holds, dropped by
		// the columns grid in this same run, reports through the
		// claimed-column gate below.
		if currentRow != nil && name == row.Origin &&
			slices.Equal(effectiveColumns(row.Columns, renameMap), effectiveColumns(currentRow.Columns, renameMap)) &&
			strings.TrimSpace(row.RefTable) == currentRow.RefTable &&
			slices.Equal(effectiveColumns(row.RefColumns, renameMap), effectiveColumns(currentRow.RefColumns, renameMap)) &&
			sameActionStrings(row.OnUpdate, currentRow.OnUpdate) &&
			sameActionStrings(row.OnDelete, currentRow.OnDelete) {
			continue
		}

		// The referencing columns: each names a column of this table in
		// either the pre-rename or the final spelling (the server
		// matches the pre-rename name and rewrites); both resolve to
		// the final name here. Chained renames resolve the same way the
		// server resolves them: one rewrite step from the matched
		// original.
		columns := make([]string, 0, len(row.Columns))
		for _, column := range row.Columns {
			column = strings.TrimSpace(column)
			if column == "" {
				return foreignKeyPlan{}, planConflict(domain.StructureReasonConstraintColumnMissing,
					"the constraint "+name+" names an empty column",
					map[string]any{"name": name})
			}
			if renamed, ok := renameMap[column]; ok {
				column = renamed
			} else if !currentColumnNames[column] {
				return foreignKeyPlan{}, planConflict(domain.StructureReasonConstraintColumnMissing,
					"the constraint "+name+" names column "+column+", which does not exist",
					map[string]any{"name": name, "column": column})
			}
			columns = append(columns, column)
		}
		if len(columns) == 0 {
			return foreignKeyPlan{}, planConflict(domain.StructureReasonConstraintColumnMissing,
				"the constraint "+name+" has no columns",
				map[string]any{"name": name})
		}

		// The reference: same-schema table, one referenced column per
		// referencing column. A cross-schema spelling refuses — the
		// editor speaks one schema.
		refTable := strings.TrimSpace(row.RefTable)
		if refTable == "" {
			return foreignKeyPlan{}, planConflict(domain.StructureReasonReferenceInvalid,
				"the constraint "+name+" has no referenced table",
				map[string]any{"name": name})
		}
		if strings.Contains(refTable, ".") {
			return foreignKeyPlan{}, planConflict(domain.StructureReasonReferenceInvalid,
				"the constraint "+name+" references "+refTable+" across schemas; only same-schema references are accepted",
				map[string]any{"name": name, "table": refTable})
		}
		refColumns := make([]string, 0, len(row.RefColumns))
		for _, column := range row.RefColumns {
			column = strings.TrimSpace(column)
			if column == "" {
				return foreignKeyPlan{}, planConflict(domain.StructureReasonReferenceInvalid,
					"the constraint "+name+" names an empty referenced column",
					map[string]any{"name": name})
			}
			// A self-reference's referenced columns are this table's own
			// columns: the same rename projection applies (the rendered
			// clause must spell final names — the rename happens inside
			// this same ALTER).
			if refTable == table {
				if renamed, ok := renameMap[column]; ok {
					column = renamed
				}
			}
			refColumns = append(refColumns, column)
		}
		if len(refColumns) != len(columns) {
			return foreignKeyPlan{}, planConflict(domain.StructureReasonReferenceInvalid,
				"the constraint "+name+" references a different column count than it spans",
				map[string]any{"name": name})
		}

		// The actions: "" carries the current word (a new constraint
		// spells NO ACTION — the catalog's word for an undeclared
		// action, the same word the grid shows), a staged word maps to
		// its DDL form; anything else refuses.
		currentUpdate, currentDelete := "NO ACTION", "NO ACTION"
		if currentRow != nil {
			currentUpdate, currentDelete = currentRow.OnUpdate, currentRow.OnDelete
		}
		onUpdate, err := stagedAction(row.OnUpdate, currentUpdate, name)
		if err != nil {
			return foreignKeyPlan{}, err
		}
		onDelete, err := stagedAction(row.OnDelete, currentDelete, name)
		if err != nil {
			return foreignKeyPlan{}, err
		}

		// The referenced side: the table must exist in this schema and
		// carry every named column — the catalog read is the judge. A
		// self-reference reads this table's own final names.
		refColumnNames := make(map[string]bool)
		if refTable == table {
			for columnName := range currentColumnNames {
				refColumnNames[columnName] = true
			}
		} else {
			exists, err := conn.tableExists(ctx, pooled, schema, refTable)
			if err != nil {
				return foreignKeyPlan{}, err
			}
			if !exists {
				return foreignKeyPlan{}, planConflict(domain.StructureReasonReferenceTableMissing,
					"the constraint "+name+" references "+refTable+", which does not exist",
					map[string]any{"name": name, "table": refTable})
			}
			refDefinitions, err := conn.columnDefinitions(ctx, pooled, schema, refTable)
			if err != nil {
				return foreignKeyPlan{}, err
			}
			for _, definition := range refDefinitions {
				refColumnNames[definition.Name] = true
			}
		}
		for _, column := range refColumns {
			if !refColumnNames[column] {
				return foreignKeyPlan{}, planConflict(domain.StructureReasonReferenceColumnMissing,
					"the constraint "+name+" references column "+column+", which does not exist in "+refTable,
					map[string]any{"name": name, "column": column, "table": refTable})
			}
		}

		// A redefinition drops the constraint it edits — the same name
		// (the drop clause precedes the add) or the rename's origin
		// name.
		if currentRow != nil {
			changedOrigins[row.Origin] = true
			plan.drop = append(plan.drop, "DROP FOREIGN KEY "+quoteIdent(row.Origin))
		}
		plan.add = append(plan.add,
			foreignKeyAddClause(name, columns, refTable, refColumns, onUpdate, onDelete))
	}

	// A dropped column may not take a surviving constraint with it:
	// the clause order drops foreign keys first, so a constraint the
	// run also drops (a whole-grid drop or a redefinition pair)
	// releases its columns — only the run's survivors gate.
	for _, constraint := range current {
		if !claimed[constraint.Name] || changedOrigins[constraint.Name] {
			continue
		}
		for _, column := range constraint.Columns {
			if dropped[column] {
				return foreignKeyPlan{}, planConflict(domain.StructureReasonConstraintColumnClaimed,
					"the column "+column+" is referenced by the foreign key "+constraint.Name+": drop the constraint first",
					map[string]any{"column": column, "name": constraint.Name})
			}
		}
	}

	// The adds emit in name order (the drop clauses read the current
	// catalog's own name order): a row reorder does not move the
	// statements, so the confirm hash stays stable.
	sort.Strings(plan.add)

	// The schema-scope name gate: constraint names are unique across
	// every table of the schema, so a new (or renamed) name must not
	// collide with any existing constraint — the same table's included
	// (an unchanged row skips above on name == origin; a renamed row's
	// new name is free only if nobody holds it).
	newNames := make([]string, 0, len(draft))
	for _, row := range draft {
		if row.Origin == "" || strings.TrimSpace(row.Name) != row.Origin {
			newNames = append(newNames, strings.TrimSpace(row.Name))
		}
	}
	if len(newNames) > 0 {
		owners, err := conn.schemaForeignKeyOwners(ctx, pooled, schema)
		if err != nil {
			return foreignKeyPlan{}, err
		}
		for _, row := range draft {
			name := strings.TrimSpace(row.Name)
			if row.Origin != "" && name == row.Origin {
				continue
			}
			if owner, ok := owners[name]; ok {
				return foreignKeyPlan{}, planConflict(domain.StructureReasonConstraintNameExists,
					"the constraint name "+name+" is already used by "+owner,
					map[string]any{"name": name, "table": owner})
			}
		}
	}
	return plan, nil
}

// sameActionStrings compares a staged action word against the current
// one through the synonym equivalence (an empty stage carries the
// current value). The unchanged pre-check's raw-spelling comparison.
func sameActionStrings(staged, current string) bool {
	if staged == "" {
		return true
	}
	word, ok := actionValues[strings.ToLower(strings.TrimSpace(staged))]
	if !ok {
		return false
	}
	return sameAction(current, word)
}

// stagedAction resolves one action side: "" carries the current value, a
// staged word maps through actionValues, anything else refuses.
func stagedAction(staged, current, name string) (string, error) {
	if staged == "" {
		return current, nil
	}
	word, ok := actionValues[strings.ToLower(strings.TrimSpace(staged))]
	if !ok {
		return "", planConflict(domain.StructureReasonActionInvalid,
			"the constraint "+name+" stages an unsupported action: "+staged,
			map[string]any{"name": name, "action": staged})
	}
	return word, nil
}

// effectiveColumns projects a column list through the renames (one
// step per entry — the server matches the pre-rename spelling and
// rewrites once).
func effectiveColumns(columns []string, renameMap map[string]string) []string {
	if len(renameMap) == 0 {
		return columns
	}
	projected := make([]string, len(columns))
	for index, column := range columns {
		if renamed, ok := renameMap[column]; ok {
			projected[index] = renamed
		} else {
			projected[index] = column
		}
	}
	return projected
}

// foreignKeyAddClause renders the ADD clause with both actions spelled
// out — the plan shows what will run, never a server default.
func foreignKeyAddClause(name string, columns []string, refTable string, refColumns []string, onUpdate, onDelete string) string {
	var clause strings.Builder
	clause.WriteString("ADD CONSTRAINT ")
	clause.WriteString(quoteIdent(name))
	clause.WriteString(" FOREIGN KEY (")
	clause.WriteString(quoteIdentList(columns))
	clause.WriteString(") REFERENCES ")
	clause.WriteString(quoteIdent(refTable))
	clause.WriteString(" (")
	clause.WriteString(quoteIdentList(refColumns))
	clause.WriteString(") ON UPDATE ")
	clause.WriteString(onUpdate)
	clause.WriteString(" ON DELETE ")
	clause.WriteString(onDelete)
	return clause.String()
}

func quoteIdentList(names []string) string {
	quoted := make([]string, len(names))
	for index, name := range names {
		quoted[index] = quoteIdent(name)
	}
	return strings.Join(quoted, ", ")
}

// tableExists reads the schema's table catalog.
func (conn *Conn) tableExists(ctx context.Context, pooled *sql.Conn, schema, table string) (bool, error) {
	var one int
	err := pooled.QueryRowContext(ctx, `
		SELECT 1 FROM information_schema.tables
		WHERE table_schema = ? AND table_name = ?`, schema, table).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, conn.wrapQueryError(err)
	}
	return true, nil
}

// schemaForeignKeyOwners maps every foreign key name of the schema to
// its owning table — the schema-scope uniqueness gate's catalog.
func (conn *Conn) schemaForeignKeyOwners(ctx context.Context, pooled *sql.Conn, schema string) (map[string]string, error) {
	rows, err := pooled.QueryContext(ctx, `
		SELECT constraint_name, table_name FROM information_schema.table_constraints
		WHERE constraint_schema = ? AND constraint_type = 'FOREIGN KEY'`, schema)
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
