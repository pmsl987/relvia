package mysql

import (
	"context"
	"errors"
	"testing"

	"github.com/go-sql-driver/mysql"

	"github.com/ykan821/kingfisher/internal/domain"
)

func TestKeyWhere(t *testing.T) {
	t.Run("one equality per key column, AND-joined", func(t *testing.T) {
		got := keyWhere(domain.ChangeSet{KeyColumns: []string{"tenant", "code"}})
		if got != "`tenant` = ? AND `code` = ?" {
			t.Errorf("keyWhere = %q", got)
		}
	})

	t.Run("single key keeps the plain equality", func(t *testing.T) {
		got := keyWhere(domain.ChangeSet{KeyColumns: []string{"id"}})
		if got != "`id` = ?" {
			t.Errorf("keyWhere = %q", got)
		}
	})
}

func TestApplyChangesRejectsKeylessSet(t *testing.T) {
	_, err := (&Conn{}).ApplyChanges(context.Background(), domain.ChangeSet{KeyColumns: nil})
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeRpcBadParams {
		t.Fatalf("expected a bad-params domain error, got %v", err)
	}
}

func TestApplyErrorParams(t *testing.T) {
	t.Run("mysql error surfaces the protocol code", func(t *testing.T) {
		inner := &mysql.MySQLError{Number: 1451, Message: "Cannot delete or update a parent row"}
		err := applyError("delete[0]", inner)
		var coded *domain.Error
		if !errors.As(err, &coded) {
			t.Fatalf("expected a domain error, got %T", err)
		}
		if coded.Code != domain.ErrCodeQueryApplyFailed {
			t.Errorf("code = %q, want %q", coded.Code, domain.ErrCodeQueryApplyFailed)
		}
		if coded.Params["err_code"] != uint16(1451) {
			t.Errorf("err_code = %v, want 1451", coded.Params["err_code"])
		}
		if coded.Params["where"] != "delete[0]" {
			t.Errorf("where = %v, want delete[0]", coded.Params["where"])
		}
		if coded.Params["reason"] == "" {
			t.Error("reason is empty")
		}
	})

	t.Run("plain error has no err_code", func(t *testing.T) {
		err := applyError("", errors.New("connection refused"))
		var coded *domain.Error
		if !errors.As(err, &coded) {
			t.Fatalf("expected a domain error, got %T", err)
		}
		if _, ok := coded.Params["err_code"]; ok {
			t.Errorf("err_code present on a plain error: %v", coded.Params["err_code"])
		}
		if _, ok := coded.Params["where"]; ok {
			t.Errorf("where present without a statement index: %v", coded.Params["where"])
		}
	})
}

func TestInsertStatement(t *testing.T) {
	t.Run("zero values is the empty insert row: one row of column defaults", func(t *testing.T) {
		changes := domain.ChangeSet{Schema: "shop", Table: "orders"}
		query, args := insertStatement(changes, domain.RowInsert{})
		if query != "INSERT INTO `shop`.`orders` () VALUES ()" {
			t.Errorf("empty insert renders %q", query)
		}
		if args != nil {
			t.Errorf("empty insert carries args %v", args)
		}
	})

	t.Run("typed cells ride placeholders", func(t *testing.T) {
		changes := domain.ChangeSet{Schema: "shop", Table: "orders"}
		insert := domain.RowInsert{Values: []domain.CellChange{
			{Column: "name", Value: "new"},
			{Column: "qty", Value: 3},
		}}
		query, args := insertStatement(changes, insert)
		if query != "INSERT INTO `shop`.`orders` (`name`, `qty`) VALUES (?, ?)" {
			t.Errorf("typed insert renders %q", query)
		}
		if len(args) != 2 || args[0] != "new" || args[1] != 3 {
			t.Errorf("typed insert args = %v", args)
		}
	})
}
