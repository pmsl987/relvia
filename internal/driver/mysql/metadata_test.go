package mysql

import (
	"context"
	"database/sql"
	"errors"
	"net"
	"testing"

	"github.com/ykan821/relvia/internal/domain"
)

// failingExecutor is a catalogExecutor whose every query fails with the
// injected error — the shared read paths' classification contract needs
// no server to lock.
type failingExecutor struct {
	err error
}

func (f failingExecutor) QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error) {
	return nil, f.err
}

func (f failingExecutor) QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row {
	return nil
}

func TestCatalogReadPathsClassifyQueryFailures(t *testing.T) {
	conn := &Conn{host: "db.local", port: 3306}
	exec := failingExecutor{err: errors.New("Error 1146: gone mid-read")}

	cases := []struct {
		name string
		read func() error
	}{
		{"foreign key definitions", func() error {
			_, err := conn.foreignKeyDefinitions(context.Background(), exec, "app", "users")
			return err
		}},
		{"check definitions", func() error {
			_, err := conn.checkDefinitions(context.Background(), exec, "app", "users")
			return err
		}},
		{"trigger definitions", func() error {
			_, err := conn.triggerDefinitions(context.Background(), exec, "app", "users")
			return err
		}},
		{"index definition order", func() error {
			_, err := conn.indexDefinitionOrder(context.Background(), exec, "app", "users")
			return err
		}},
		{"show create table", func() error {
			_, err := conn.showCreateTable(context.Background(), exec, "app", "users")
			return err
		}},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			coded, ok := testCase.read().(*domain.Error)
			if !ok {
				t.Fatalf("want domain.Error, got %T", testCase.read())
			}
			if coded.Code != domain.ErrCodeDriverQuery {
				t.Fatalf("code: want %s, got %s", domain.ErrCodeDriverQuery, coded.Code)
			}
		})
	}
}

func TestShowCreateTableKeepsCancellation(t *testing.T) {
	conn := &Conn{host: "db.local", port: 3306}
	exec := failingExecutor{err: context.Canceled}

	_, err := conn.showCreateTable(context.Background(), exec, "app", "users")
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("want the bare context.Canceled, got %v", err)
	}
	var coded *domain.Error
	if errors.As(err, &coded) {
		t.Fatalf("cancellation must not classify: %s", coded.Code)
	}
}

func TestShowCreateTableClassifiesDialFailures(t *testing.T) {
	conn := &Conn{host: "10.255.255.1", port: 3306}
	exec := failingExecutor{err: &net.OpError{Op: "dial", Net: "tcp",
		Err: errors.New("connectex: timed out")}}

	_, err := conn.showCreateTable(context.Background(), exec, "app", "users")
	coded, ok := err.(*domain.Error)
	if !ok {
		t.Fatalf("want domain.Error, got %T", err)
	}
	if coded.Code != domain.ErrCodeDriverDial {
		t.Fatalf("code: want %s, got %s", domain.ErrCodeDriverDial, coded.Code)
	}
}

func TestTableKindOf(t *testing.T) {
	cases := []struct {
		name      string
		tableType string
		want      domain.TableKind
	}{
		{"the base-table word is a table", "BASE TABLE", domain.TableKindTable},
		{"the view word is a view", "VIEW", domain.TableKindView},
		{"any other word reads as a view", "SYSTEM VIEW", domain.TableKindView},
		{"an empty word reads as a view", "", domain.TableKindView},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if got := tableKindOf(testCase.tableType); got != testCase.want {
				t.Fatalf("want %s, got %s", testCase.want, got)
			}
		})
	}
}

func TestColumnInsertRequired(t *testing.T) {
	ptr := func(value string) *string { return &value }

	cases := []struct {
		name         string
		nullable     bool
		defaultValue *string
		extra        string
		want         bool
	}{
		{
			name:     "NOT NULL with no default blocks the insert",
			nullable: false, want: true,
		},
		{
			name:     "nullable columns fall back to NULL",
			nullable: true, want: false,
		},
		{
			name:         "a declared default fills the omission",
			nullable:     false,
			defaultValue: ptr("user"), want: false,
		},
		{
			name:         "an explicit DEFAULT NULL is still a default",
			nullable:     false,
			defaultValue: ptr("NULL"), want: false,
		},
		{
			name:     "auto_increment fills its own value",
			nullable: false, extra: "auto_increment", want: false,
		},
		{
			name:     "an expression default is a default",
			nullable: false, extra: "DEFAULT_GENERATED", want: false,
		},
		{
			name:     "on update implies an implicit timestamp default",
			nullable: false, extra: "on update CURRENT_TIMESTAMP", want: false,
		},
		{
			name:     "a generated column computes its own value",
			nullable: false, extra: "STORED GENERATED", want: false,
		},
		{
			name:     "an unrecognized extra marker keeps the column required",
			nullable: false, extra: "ST_UNKNOWN", want: true,
		},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got := columnInsertRequired(testCase.nullable, testCase.defaultValue, testCase.extra)
			if got != testCase.want {
				t.Fatalf("want %t, got %t", testCase.want, got)
			}
		})
	}
}

func TestWrapQueryErrorClassifiesDialFailures(t *testing.T) {
	conn := &Conn{host: "10.255.255.1", port: 3306}

	cases := []struct {
		name string
		err  error
		code string
	}{
		{
			"a dial failure keeps the endpoint",
			&net.OpError{Op: "dial", Net: "tcp",
				Err: errors.New("connectex: timed out")},
			domain.ErrCodeDriverDial,
		},
		{
			"a read failure is a query failure, not a dial",
			&net.OpError{Op: "read", Net: "tcp",
				Err: errors.New("connection reset")},
			domain.ErrCodeDriverQuery,
		},
		{
			"a driver error is a query failure",
			errors.New("Error 1045: Access denied"),
			domain.ErrCodeDriverQuery,
		},
		{
			"a wrapped dial failure still classifies",
			errors.Join(errors.New("outer"),
				&net.OpError{Op: "dial", Net: "tcp", Err: errors.New("timed out")}),
			domain.ErrCodeDriverDial,
		},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			coded, ok := conn.wrapQueryError(testCase.err).(*domain.Error)
			if !ok {
				t.Fatalf("want domain.Error, got %T", conn.wrapQueryError(testCase.err))
			}
			if coded.Code != testCase.code {
				t.Fatalf("code: want %s, got %s", testCase.code, coded.Code)
			}
		})
	}
}

func TestWrapQueryErrorCarriesEndpointAndReason(t *testing.T) {
	conn := &Conn{host: "db.local", port: 3307}

	dial := conn.wrapQueryError(&net.OpError{Op: "dial", Net: "tcp", Err: errors.New("timed out")})
	coded := dial.(*domain.Error)
	if coded.Params["host"] != "db.local" || coded.Params["port"] != 3307 {
		t.Fatalf("dial params: %+v", coded.Params)
	}

	query := conn.wrapQueryError(errors.New("Error 1146: table missing"))
	coded = query.(*domain.Error)
	if coded.Detail != "Error 1146: table missing" {
		t.Fatalf("query detail: %q", coded.Detail)
	}
}
