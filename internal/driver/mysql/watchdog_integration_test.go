package mysql

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"testing"
	"time"
)

// probeMarkedStatements counts the server threads executing a statement
// carrying the marker; the second value is one matching thread id, or 0.
func probeMarkedStatements(t *testing.T, control *sql.DB, ctx context.Context, marker string) (int, int) {
	t.Helper()
	var running, id int
	if err := control.QueryRowContext(ctx,
		"SELECT COUNT(*), COALESCE(MAX(Id), 0) FROM INFORMATION_SCHEMA.PROCESSLIST WHERE Info LIKE ? AND Id <> CONNECTION_ID()",
		"%"+marker+"%").Scan(&running, &id); err != nil {
		t.Fatalf("probe processlist: %v", err)
	}
	return running, id
}

// runWatchedKillScenario runs one watched statement, cancels it once the
// server is executing, and asserts the error surfaces as
// context.Canceled while the server-side statement stops within a
// bounded wait.
func runWatchedKillScenario(t *testing.T, dsn string) {
	t.Helper()
	ctx := context.Background()

	control, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatalf("open control: %v", err)
	}
	t.Cleanup(func() { _ = control.Close() })
	if err := control.PingContext(ctx); err != nil {
		t.Fatalf("ping: %v", err)
	}

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	marker := fmt.Sprintf("kingfisher_wd_%d", time.Now().UnixNano())
	statement := "SELECT SLEEP(30) /* " + marker + " */"

	queryCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	outcome := make(chan error, 1)
	go func() {
		_, err := conn.ExecSql(queryCtx, statement, "", 0)
		outcome <- err
	}()

	deadline := time.Now().Add(5 * time.Second)
	for {
		if running, _ := probeMarkedStatements(t, control, ctx, marker); running == 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("statement never reached the server processlist")
		}
		time.Sleep(50 * time.Millisecond)
	}

	cancel()
	if err := <-outcome; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled statement must surface context.Canceled, got %v", err)
	}

	deadline = time.Now().Add(5 * time.Second)
	for {
		if running, _ := probeMarkedStatements(t, control, ctx, marker); running == 0 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("watchdog did not stop the server-side statement within 5s")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// TestKillWatchdogIntegration pins the kill-watchdog contract: a
// cancelled watched statement stops on the server within a bounded
// wait, on a default session and on a read-only session alike.
func TestKillWatchdogIntegration(t *testing.T) {
	dsn := os.Getenv("KF_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("KF_TEST_MYSQL_DSN not set; skipping real-MySQL integration")
	}
	t.Run("default session", func(t *testing.T) {
		runWatchedKillScenario(t, dsn)
	})
	t.Run("read-only session", func(t *testing.T) {
		runWatchedKillScenario(t, dsn+"?transaction_read_only=1")
	})
}

// TestKillWatchdogNoLateKillIntegration pins the ordering invariant: a
// connection released after a cancelled statement must serve new
// statements untouched — the watchdog may not kill a thread whose lease
// has returned it.
func TestKillWatchdogNoLateKillIntegration(t *testing.T) {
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

	conn, err := openPool(dsn)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	defer conn.Close()

	marker := fmt.Sprintf("kingfisher_wd_%d", time.Now().UnixNano())
	queryCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	outcome := make(chan error, 1)
	go func() {
		_, err := conn.ExecSql(queryCtx, "SELECT SLEEP(30) /* "+marker+" */", "", 0)
		outcome <- err
	}()

	deadline := time.Now().Add(5 * time.Second)
	for {
		if running, _ := probeMarkedStatements(t, control, ctx, marker); running == 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("statement never reached the server processlist")
		}
		time.Sleep(50 * time.Millisecond)
	}

	cancel()
	if err := <-outcome; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled statement must surface context.Canceled, got %v", err)
	}

	// Statements on recycled pool connections must all complete: a late
	// KILL against a reused thread would surface here as a statement
	// error.
	for index := 0; index < 20; index++ {
		if _, err := conn.ExecSql(ctx, "SELECT 1", "", 0); err != nil {
			t.Fatalf("statement %d on a recycled connection must complete: %v", index, err)
		}
	}
}
