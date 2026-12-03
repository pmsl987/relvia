package mysql

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/go-sql-driver/mysql"
)

// TestMapKilled pins the interrupted-statement mapping: errno 1317 (the
// KILL taking effect before the driver surfaced the cancel) reads as
// context.Canceled; every other error passes through untouched.
func TestMapKilled(t *testing.T) {
	if got := mapKilled(nil); got != nil {
		t.Fatalf("nil must stay nil, got %v", got)
	}
	if got := mapKilled(context.Canceled); !errors.Is(got, context.Canceled) {
		t.Fatalf("context.Canceled must pass through, got %v", got)
	}
	interrupted := &mysql.MySQLError{Number: 1317, Message: "Query execution was interrupted"}
	if got := mapKilled(interrupted); !errors.Is(got, context.Canceled) {
		t.Fatalf("errno 1317 must map to context.Canceled, got %v", got)
	}
	noSuchThread := &mysql.MySQLError{Number: 1094, Message: "Unknown thread"}
	if got := mapKilled(noSuchThread); !errors.Is(got, noSuchThread) {
		t.Fatal("errno 1094 must pass through untouched")
	}
	plain := fmt.Errorf("dial refused")
	if got := mapKilled(plain); !errors.Is(got, plain) {
		t.Fatal("a plain error must pass through untouched")
	}
}
