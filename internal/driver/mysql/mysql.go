// Package mysql implements the driver interface for MySQL.
package mysql

import (
	"context"
	"database/sql"
	"fmt"
	"strconv"
	"strings"
	"sync"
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
// maxOpenConnections bounds every pool this driver opens: grid pages,
// exports, metadata all pull from here, and the cap keeps the app from
// starving a shared MySQL server's connection budget. Over the cap,
// database/sql queues instead of rejecting.
const maxOpenConnections = 32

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
	db.SetMaxOpenConns(maxOpenConnections)
	cfg, err := mysql.ParseDSN(dsn)
	if err != nil {
		return nil, domain.NewError(domain.ErrCodeDriverDial,
			map[string]any{"host": config.Host, "port": config.Port}, err.Error())
	}
	return &Conn{db: db, dsn: cfg, host: config.Host, port: config.Port,
		readOnly: config.ReadOnly, schemaPools: map[string]*sql.DB{}}, nil
}

// openPool builds a Conn from a raw DSN (shared with integration tests).
func openPool(dsn string) (*Conn, error) {
	db, err := sql.Open("mysql", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(maxOpenConnections)
	cfg, err := mysql.ParseDSN(dsn)
	if err != nil {
		return nil, err
	}
	return &Conn{db: db, dsn: cfg, schemaPools: map[string]*sql.DB{}}, nil
}

// Conn wraps the database/sql pool. host/port are kept for error params
// — the pool is lazy, so a failed dial surfaces on the first query,
// long after the config is out of scope. dsn is the parsed config the
// per-schema pools (see poolFor) clone.
type Conn struct {
	db       *sql.DB
	dsn      *mysql.Config
	host     string
	port     int
	readOnly bool // the dial pinned transaction_read_only; DDL needs the client gate

	schemaMutex sync.Mutex
	schemaPools map[string]*sql.DB
	closed      bool // under schemaMutex: no pool may appear after Close

	statsMutex         sync.Mutex
	statsColumnsProbed bool // under statsMutex: the VERSION() probe ran once
	modernStatsColumns bool // under statsMutex: statistics carries the 8.0 columns
}

// Ping performs the dial (on a fresh pool) or verifies liveness.
func (conn *Conn) Ping(ctx context.Context) error {
	if err := conn.db.PingContext(ctx); err != nil {
		return domain.NewError(domain.ErrCodeDriverPing, nil, err.Error())
	}
	return nil
}

// modernStatisticsColumns reports whether information_schema.statistics
// carries the 8.0 columns (is_visible, expression): MySQL 8+ only —
// 5.7 and MariaDB lack both at every version, and a SELECT naming them
// dies as an unknown column. Probed once from VERSION() and cached for
// the connection's life. TiDB's 5.7-style banner degrades to the
// legacy read: columns it actually has go unread — the safe direction.
func (conn *Conn) modernStatisticsColumns(ctx context.Context) (bool, error) {
	conn.statsMutex.Lock()
	defer conn.statsMutex.Unlock()
	if conn.statsColumnsProbed {
		return conn.modernStatsColumns, nil
	}
	var banner string
	if err := conn.db.QueryRowContext(ctx, "SELECT VERSION()").Scan(&banner); err != nil {
		return false, conn.wrapQueryError(err)
	}
	conn.statsColumnsProbed = true
	conn.modernStatsColumns = modernStatisticsBanner(banner)
	return conn.modernStatsColumns, nil
}

// modernStatisticsBanner parses the VERSION() banner: MySQL 8+ carries
// the 8.0 statistics columns; a MariaDB banner carries neither column
// at any version.
func modernStatisticsBanner(banner string) bool {
	if strings.Contains(banner, "MariaDB") {
		return false
	}
	dot := strings.IndexByte(banner, '.')
	if dot <= 0 {
		return false
	}
	major, err := strconv.Atoi(banner[:dot])
	return err == nil && major >= 8
}

// Close releases the pools — the schema pools outside the lock, so a
// pool still serving a statement never blocks the others.
func (conn *Conn) Close() error {
	conn.schemaMutex.Lock()
	conn.closed = true
	pools := make([]*sql.DB, 0, len(conn.schemaPools))
	for key, pool := range conn.schemaPools {
		pools = append(pools, pool)
		delete(conn.schemaPools, key)
	}
	conn.schemaMutex.Unlock()
	for _, pool := range pools {
		_ = pool.Close()
	}
	return conn.db.Close()
}

func buildDSN(config domain.ConnConfig) (string, error) {
	if config.Host == "" || config.Port <= 0 {
		return "", domain.NewError(domain.ErrCodeConnInvalid,
			map[string]any{"field": "host"}, "host and port are required")
	}
	// Params fill first so the client-owned keys below overwrite any
	// user copy.
	settings := map[string]string{}
	for key, value := range config.Params {
		settings[key] = value
	}
	settings["charset"] = "utf8mb4"
	// No parseTime: every read scans RawBytes (which sees MySQL's own
	// display text regardless), and no path scans time.Time — the flag
	// was dead weight, and dropping it keeps a future time.Time reader
	// from silently pulling UTC into the wire.
	settings["interpolateParams"] = "true"
	// Stacked statements stay off no matter what user params carry:
	// the raw WHERE channel feeds user text into single-statement
	// calls — one call, one statement is the invariant they run on.
	settings["multiStatements"] = "false"
	// User-marked read-only connections pin the session server-side:
	// writes are rejected by MySQL itself, not by a client-side promise.
	if config.ReadOnly {
		settings["transaction_read_only"] = "1"
	}
	// The orphan backstop of the lease model: a session cap on SELECT
	// execution time bounds a query left running by a dead process (the
	// lease reaper lives with the process). User params may override it
	// (0 disables); the value is milliseconds.
	if _, set := settings["max_execution_time"]; !set {
		settings["max_execution_time"] = "600000"
	}
	// Timeouts live on the Config fields only — duplicating them in
	// Params would emit two competing DSN keys. Reads are uncapped:
	// MySQL sends nothing while a query executes, so a read deadline
	// would silently cap query time; cancellation is the user's lever.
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
