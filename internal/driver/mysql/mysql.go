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

// Connect dials the server described by config. The returned Conn holds
// a database/sql pool; Ping verifies reachability.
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
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close() // cleanup path: the dial error is what matters
		return nil, domain.NewError(domain.ErrCodeDriverDial,
			map[string]any{"host": config.Host, "port": config.Port}, err.Error())
	}
	return &Conn{db: db}, nil
}

// Conn wraps the database/sql pool.
type Conn struct {
	db *sql.DB
}

// Ping verifies the connection is alive.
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
	settings := map[string]string{
		"charset":           "utf8mb4",
		"parseTime":         "true",
		"timeout":           "5s",
		"readTimeout":       "10s",
		"writeTimeout":      "10s",
		"interpolateParams": "true",
	}
	for key, value := range config.Params {
		settings[key] = value
	}
	dsnConfig := mysql.Config{
		User:                 config.User,
		Passwd:               config.Password,
		Net:                  "tcp",
		Addr:                 fmt.Sprintf("%s:%d", config.Host, config.Port),
		DBName:               config.Database,
		Params:               settings,
		Timeout:              5 * time.Second,
		ReadTimeout:          10 * time.Second,
		WriteTimeout:         10 * time.Second,
		AllowNativePasswords: true,
	}
	return dsnConfig.FormatDSN(), nil
}

func init() {
	kingfisherdriver.Register(Driver{})
}
