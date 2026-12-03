package mysql

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"strconv"
	"time"

	"github.com/go-sql-driver/mysql"
)

// watchedLease is one pool connection held under the kill watchdog:
// the connection's server thread id is captured on take, and a cancel
// of the lease context arms a watchdog that stops the running statement
// with KILL QUERY from a separate short-lived connection. The
// connection returns to the pool only in close, after the watchdog has
// finished — a late KILL can never hit a reused thread.
type watchedLease struct {
	conn   *sql.Conn
	stop   chan struct{}
	done   chan struct{}
	closed bool
}

// leaseWatched takes one pool connection, captures its thread id, and
// arms the watchdog against ctx.
func leaseWatched(ctx context.Context, pool *sql.DB, cfg *mysql.Config) (*watchedLease, error) {
	leased, err := pool.Conn(ctx)
	if err != nil {
		return nil, err
	}
	// The id capture ignores the caller's cancellation: a cancel racing
	// the capture still owns a watchdog, and the capture itself is one
	// fast round trip.
	idCtx, idCancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	var threadID uint64
	if err := leased.QueryRowContext(idCtx, "SELECT CONNECTION_ID()").Scan(&threadID); err != nil {
		idCancel()
		_ = leased.Close()
		return nil, err
	}
	idCancel()

	lease := &watchedLease{conn: leased, stop: make(chan struct{}), done: make(chan struct{})}
	go func() {
		defer close(lease.done)
		select {
		case <-ctx.Done():
			killThread(cfg, threadID)
		case <-lease.stop:
		}
	}()
	return lease, nil
}

// Conn exposes the leased connection for the statements the caller
// runs under the watch.
func (lease *watchedLease) Conn() *sql.Conn { return lease.conn }

// close stops the watchdog (waiting out a KILL already in flight) and
// returns the connection to the pool.
func (lease *watchedLease) close() {
	if lease.closed {
		return
	}
	lease.closed = true
	close(lease.stop)
	<-lease.done
	_ = lease.conn.Close()
}

// runWatched runs fn on one watched lease: the lease lives exactly as
// long as fn, so every statement and its result consumption stay on
// the watched connection.
func runWatched(ctx context.Context, pool *sql.DB, cfg *mysql.Config, fn func(leased *sql.Conn) error) error {
	lease, err := leaseWatched(ctx, pool, cfg)
	if err != nil {
		return err
	}
	fnErr := fn(lease.Conn())
	lease.close()
	return fnErr
}

// killThread stops the thread's current statement (KILL QUERY, not
// KILL CONNECTION: the session stays up for its own rollback path).
// 1094 (no such thread) is the normal race with natural completion and
// stays silent; any other failure leaves the driver's own cancel
// behavior (dropping the connection) as the stop path.
func killThread(cfg *mysql.Config, threadID uint64) {
	killCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	db, err := sql.Open("mysql", cfg.FormatDSN())
	if err != nil {
		return
	}
	defer db.Close()
	if _, err := db.ExecContext(killCtx, "KILL QUERY "+strconv.FormatUint(threadID, 10)); err != nil {
		var mysqlErr *mysql.MySQLError
		if errors.As(err, &mysqlErr) && mysqlErr.Number == 1094 {
			return
		}
		slog.Debug("mysql: kill query failed", "thread", threadID, "err", err)
	}
}

// mapKilled normalizes the outcome of a watched statement: a context
// cancel travels as itself; the server interrupt error (1317 — the
// KILL took effect before the driver surfaced the cancel) becomes
// context.Canceled so the service layer codes it query.cancelled.
func mapKilled(err error) error {
	if err == nil || errors.Is(err, context.Canceled) {
		return err
	}
	var mysqlErr *mysql.MySQLError
	if errors.As(err, &mysqlErr) && mysqlErr.Number == 1317 {
		return context.Canceled
	}
	return err
}
