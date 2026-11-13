// Package mysql implements the driver interface for MySQL.
package mysql

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/go-sql-driver/mysql"

	"github.com/ykan821/kingfisher/internal/domain"
	kingfisherdriver "github.com/ykan821/kingfisher/internal/driver"
)

// Driver connects to MySQL servers.
type Driver struct{}

// Name returns the driver name used in connection configs.
func (Driver) Name() string { return "mysql" }

// Connect opens a pool for the server described by config. The pool is
// lazy: the first query or ping performs the actual dial, which is the
// caller's verification step (see the connection service).
func (Driver) Connect(ctx context.Context, config domain.ConnConfig) (kingfisherdriver.Conn, error) {
	dsn, err := buildDSN(config)
	if err != nil {
		return nil, err
	}
	db, err := sql.Open("mysql", dsn)
	if err != nil {
		return nil, domain.NewError(domain.ErrCodeDriverDial,
			map[string]any{"host": config.Host, "port": config.Port}, err.Error())
	}
	return &Conn{db: db, host: config.Host, port: config.Port}, nil
}

// openPool builds a Conn from a raw DSN (shared with integration tests).
func openPool(dsn string) (*Conn, error) {
	db, err := sql.Open("mysql", dsn)
	if err != nil {
		return nil, err
	}
	return &Conn{db: db}, nil
}

// Conn wraps the database/sql pool. host/port are kept for error params
// — the pool is lazy, so a failed dial surfaces on the first query,
// long after the config is out of scope.
type Conn struct {
	db   *sql.DB
	host string
	port int
}

// Ping performs the dial (on a fresh pool) or verifies liveness.
func (conn *Conn) Ping(ctx context.Context) error {
	if err := conn.db.PingContext(ctx); err != nil {
		return domain.NewError(domain.ErrCodeDriverPing, nil, err.Error())
	}
	return nil
}

// Close releases the pool.
func (conn *Conn) Close() error { return conn.db.Close() }

func buildDSN(config domain.ConnConfig) (string, error) {
	if config.Host == "" || config.Port <= 0 {
		return "", domain.NewError(domain.ErrCodeConnInvalid,
			map[string]any{"field": "host"}, "host and port are required")
	}
	// Params fill first: the read-only variable below must stay
	// non-overridable — user params never weaken the invariant.
	settings := map[string]string{}
	for key, value := range config.Params {
		settings[key] = value
	}
	settings["charset"] = "utf8mb4"
	settings["parseTime"] = "true"
	settings["interpolateParams"] = "true"
	// Stacked statements stay off no matter what user params carry:
	// the raw WHERE channel feeds user text into single-statement
	// calls — one call, one statement is the invariant they run on.
	settings["multiStatements"] = "false"
	// Affected-row counts report matched rows, not changed values — the
	// edit applier treats a zero count as "row vanished", and without
	// this a no-op rewrite of identical values would read as missing.
	settings["clientFoundRows"] = "true"
	// User-marked read-only connections pin the session server-side:
	// writes are rejected by MySQL itself, not by a client-side promise.
	if config.ReadOnly {
		settings["transaction_read_only"] = "1"
	}
	// Timeouts live on the Config fields only — duplicating them in
	// Params would emit two competing DSN keys. Dial and write keep
	// deadlines; reads are uncapped like every desktop client — MySQL
	// sends nothing while a query executes, so a read deadline would
	// silently become a query time limit. The real per-query limit is
	// context cancellation (Stop button, closing a tab), and capping
	// long statements server-side is the DBA's lever, not the client's.
	dsnConfig := mysql.Config{
		User:                 config.User,
		Passwd:               config.Password,
		Net:                  "tcp",
		Addr:                 fmt.Sprintf("%s:%d", config.Host, config.Port),
		DBName:               config.Database,
		Params:               settings,
		Timeout:              5 * time.Second,
		ReadTimeout:          0,
		WriteTimeout:         10 * time.Second,
		AllowNativePasswords: true,
	}
	return dsnConfig.FormatDSN(), nil
}

func init() {
	kingfisherdriver.Register(Driver{})
}
