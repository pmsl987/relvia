package mysql

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"testing"
	"time"

	_ "github.com/go-sql-driver/mysql"
)

// TestCancelLeavesServerQueryRunningIntegration pins the cancellation
// baseline the kill watchdog builds on: after a client-side context
// cancel the driver drops its connection, and the server keeps
// executing the query. The cleanup KILL QUERY proves the server-side
// stop mechanism works.
func TestCancelLeavesServerQueryRunningIntegration(t *testing.T) {
	dsn := os.Getenv("KF_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("KF_TEST_MYSQL_DSN not set; skipping real-MySQL integration")
	}
	ctx := context.Background()

	control, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatalf("open control: %v", err)
	}
	t.Cleanup(func() { _ = control.Close() })
	if err := control.PingContext(ctx); err != nil {
		t.Fatalf("ping: %v", err)
	}

	cancelled, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatalf("open cancelled: %v", err)
	}
	t.Cleanup(func() { _ = cancelled.Close() })

	marker := fmt.Sprintf("kingfisher_wd_%d", time.Now().UnixNano())
	query := "SELECT SLEEP(30) /* " + marker + " */"
	probe := func() (int, int) {
		t.Helper()
		var running, id int
		if err := control.QueryRowContext(ctx,
			"SELECT COUNT(*), COALESCE(MAX(Id), 0) FROM INFORMATION_SCHEMA.PROCESSLIST WHERE Info LIKE ? AND Id <> CONNECTION_ID()",
			"%"+marker+"%").Scan(&running, &id); err != nil {
			t.Fatalf("probe processlist: %v", err)
		}
		return running, id
	}

	queryCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	outcome := make(chan error, 1)
	go func() {
		rows, err := cancelled.QueryContext(queryCtx, query)
		if err == nil {
			_ = rows.Close()
		}
		outcome <- err
	}()

	// Wait until the server is executing the probe query.
	deadline := time.Now().Add(5 * time.Second)
	for {
		select {
		case err := <-outcome:
			t.Fatalf("cancelled query finished before reaching the processlist: %v", err)
		default:
		}
		if running, _ := probe(); running == 1 {
			break
		}
		if time.Now().After(deadline) {
			rows, _ := control.QueryContext(ctx, "SELECT Id, User, Host, Command, State, Info FROM INFORMATION_SCHEMA.PROCESSLIST")
			for rows.Next() {
				var id int
				var user, host, command, state, info sql.NullString
				_ = rows.Scan(&id, &user, &host, &command, &state, &info)
				t.Logf("processlist: id=%d user=%v host=%v command=%v state=%v info=%v", id, user, host, command, state, info)
			}
			_ = rows.Close()
			t.Fatal("probe query never reached the server processlist")
		}
		time.Sleep(50 * time.Millisecond)
	}

	cancel()
	if err := <-outcome; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled query must surface context.Canceled, got %v", err)
	}

	// The baseline: the server keeps executing after the client cancel.
	time.Sleep(500 * time.Millisecond)
	if running, id := probe(); running != 1 {
		t.Fatalf("server query must survive a client-side cancel; processlist rows: %d", running)
	} else if _, err := control.ExecContext(ctx, fmt.Sprintf("KILL QUERY %d", id)); err != nil {
		t.Fatalf("cleanup kill: %v", err)
	}

	// KILL QUERY stops the server-side execution within a bounded wait.
	deadline = time.Now().Add(5 * time.Second)
	for {
		if running, _ := probe(); running == 0 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("KILL QUERY did not stop the server-side query within 5s")
		}
		time.Sleep(50 * time.Millisecond)
	}
}
