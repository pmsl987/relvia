package mysql

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/go-sql-driver/mysql"

	"github.com/ykan821/kingfisher/internal/domain"
	"github.com/ykan821/kingfisher/internal/filter"
)

// ApplyChanges commits the buffered edits as one transaction: updates,
// deletes, and inserts each run as their own parameterized statements
// in one batch. Any failure — including an affected-row count != 1 on
// an update/delete, meaning the row was deleted or re-keyed
// concurrently — rolls the whole set back.
func (conn *Conn) ApplyChanges(ctx context.Context, changes domain.ChangeSet) (domain.ApplyResult, error) {
	if len(changes.KeyColumns) != 1 {
		// v1 contract: single-column primary key only; composite-key
		// tables are not editable.
		return domain.ApplyResult{}, domain.NewError(domain.ErrCodeRpcBadParams,
			map[string]any{"reason": "exactly one key column is required"}, "")
	}
	if len(changes.Updates)+len(changes.Deletes)+len(changes.Inserts) == 0 {
		return domain.ApplyResult{}, domain.NewError(domain.ErrCodeRpcBadParams,
			map[string]any{"reason": "change set is empty"}, "")
	}

	tx, err := conn.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.ApplyResult{}, applyError("", err)
	}
	// The deferred rollback is a no-op once Commit succeeds.
	defer func() { _ = tx.Rollback() }()

	result := domain.ApplyResult{}
	for index, update := range changes.Updates {
		if err := applyRowUpdate(ctx, tx, changes, update); err != nil {
			return domain.ApplyResult{}, applyError(fmt.Sprintf("update[%d]", index), err)
		}
		result.UpdatedRows++
	}
	for index, delete := range changes.Deletes {
		if err := applyRowDelete(ctx, tx, changes, delete); err != nil {
			return domain.ApplyResult{}, applyError(fmt.Sprintf("delete[%d]", index), err)
		}
		result.DeletedRows++
	}
	for index, insert := range changes.Inserts {
		if err := applyRowInsert(ctx, tx, changes, insert); err != nil {
			return domain.ApplyResult{}, applyError(fmt.Sprintf("insert[%d]", index), err)
		}
		result.InsertedRows++
	}

	if err := tx.Commit(); err != nil {
		return domain.ApplyResult{}, applyError("commit", err)
	}
	return result, nil
}

func applyRowUpdate(ctx context.Context, tx *sql.Tx, changes domain.ChangeSet, update domain.RowUpdate) error {
	if len(update.Sets) == 0 {
		return fmt.Errorf("row has no changes")
	}
	sets := make([]string, len(update.Sets))
	args := make([]any, 0, len(update.Sets)+1)
	for index, set := range update.Sets {
		sets[index] = filter.QuoteIdent(set.Column) + " = ?"
		args = append(args, set.Value)
	}
	table, whereArgs, err := keyedTable(changes, update.KeyValues)
	if err != nil {
		return err
	}
	args = append(args, whereArgs...)

	query := "UPDATE " + table + " SET " + strings.Join(sets, ", ") + " WHERE " + keyWhere(changes)
	return expectOneRow(ctx, tx, query, args)
}

func applyRowDelete(ctx context.Context, tx *sql.Tx, changes domain.ChangeSet, delete domain.RowDelete) error {
	table, whereArgs, err := keyedTable(changes, delete.KeyValues)
	if err != nil {
		return err
	}
	query := "DELETE FROM " + table + " WHERE " + keyWhere(changes)
	return expectOneRow(ctx, tx, query, append([]any{}, whereArgs...))
}

func applyRowInsert(ctx context.Context, tx *sql.Tx, changes domain.ChangeSet, insert domain.RowInsert) error {
	if len(insert.Values) == 0 {
		return fmt.Errorf("row has no values")
	}
	columns := make([]string, len(insert.Values))
	placeholders := make([]string, len(insert.Values))
	args := make([]any, len(insert.Values))
	for index, value := range insert.Values {
		columns[index] = filter.QuoteIdent(value.Column)
		placeholders[index] = "?"
		args[index] = value.Value
	}
	table := qualifiedTable(changes)
	query := "INSERT INTO " + table + " (" + strings.Join(columns, ", ") +
		") VALUES (" + strings.Join(placeholders, ", ") + ")"
	_, err := tx.ExecContext(ctx, query, args...)
	return err
}

// expectOneRow runs a statement and requires exactly one affected row;
// zero means the located row vanished (concurrent delete / re-key).
// clientFoundRows=true in the DSN makes the count match rows, not
// changed values — otherwise a no-op rewrite of identical values would
// read as "row missing".
func expectOneRow(ctx context.Context, tx *sql.Tx, query string, args []any) error {
	result, err := tx.ExecContext(ctx, query, args...)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected != 1 {
		return fmt.Errorf("row not found (deleted or re-keyed concurrently)")
	}
	return nil
}

func keyedTable(changes domain.ChangeSet, keyValues []any) (string, []any, error) {
	if len(keyValues) != len(changes.KeyColumns) {
		return "", nil, fmt.Errorf("key values must align with key columns")
	}
	return qualifiedTable(changes), keyValues, nil
}

func keyWhere(changes domain.ChangeSet) string {
	return filter.QuoteIdent(changes.KeyColumns[0]) + " = ?"
}

func qualifiedTable(changes domain.ChangeSet) string {
	return filter.QuoteIdent(changes.Schema) + "." + filter.QuoteIdent(changes.Table)
}

func applyError(where string, err error) error {
	params := map[string]any{"reason": err.Error()}
	if where != "" {
		params["where"] = where
	}
	// The protocol-level code survives server localization; the text
	// message does not.
	var mysqlErr *mysql.MySQLError
	if errors.As(err, &mysqlErr) {
		params["err_code"] = mysqlErr.Number
	}
	return domain.NewError(domain.ErrCodeQueryApplyFailed, params, "")
}
