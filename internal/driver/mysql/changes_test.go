package mysql

import (
	"errors"
	"testing"

	"github.com/go-sql-driver/mysql"

	"github.com/ykan821/kingfisher/internal/domain"
)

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
