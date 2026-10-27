package driver

import (
	"context"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

// countingDriver records dials and closes for pool assertions.
type countingDriver struct {
	name   string
	dials  int
	closed int
}

func (driver *countingDriver) Name() string { return driver.name }

func (driver *countingDriver) Connect(ctx context.Context, config domain.ConnConfig) (Conn, error) {
	driver.dials++
	return &countingConn{driver: driver}, nil
}

type countingConn struct {
	driver *countingDriver
}

func (conn *countingConn) Ping(ctx context.Context) error { return nil }
func (conn *countingConn) Close() error                   { conn.driver.closed++; return nil }
func (conn *countingConn) Schemas(ctx context.Context) ([]domain.Schema, error) {
	return nil, nil
}
func (conn *countingConn) Tables(ctx context.Context, schema string) ([]domain.TableMeta, error) {
	return nil, nil
}
func (conn *countingConn) Columns(ctx context.Context, schema, table string) ([]domain.ColumnMeta, error) {
	return nil, nil
}
func (conn *countingConn) AllForeignKeys(ctx context.Context) ([]domain.FK, error) {
	return nil, nil
}

func (conn *countingConn) ForeignKeys(ctx context.Context, schema, table string) ([]domain.FK, error) {
	return nil, nil
}

func testConfig() domain.ConnConfig {
	return domain.ConnConfig{
		ID: "conn-1", Driver: "fake-pool", Host: "h", Port: 1, User: "u", Database: "d", Password: "p",
	}
}

func TestManagerReusesPool(t *testing.T) {
	fake := &countingDriver{name: "fake-pool"}
	Register(fake)
	manager := NewManager()
	defer manager.Close()
	ctx := context.Background()

	first, err := manager.Get(ctx, testConfig())
	if err != nil {
		t.Fatal(err)
	}
	second, err := manager.Get(ctx, testConfig())
	if err != nil {
		t.Fatal(err)
	}
	if first != second || fake.dials != 1 {
		t.Fatalf("pool must be reused: dials=%d", fake.dials)
	}
}

func TestManagerInvalidatesOnConfigChange(t *testing.T) {
	fake := &countingDriver{name: "fake-pool"}
	Register(fake)
	manager := NewManager()
	defer manager.Close()
	ctx := context.Background()

	if _, err := manager.Get(ctx, testConfig()); err != nil {
		t.Fatal(err)
	}
	changed := testConfig()
	changed.Host = "elsewhere"
	if _, err := manager.Get(ctx, changed); err != nil {
		t.Fatal(err)
	}
	if fake.dials != 2 || fake.closed != 1 {
		t.Fatalf("config change must redial: dials=%d closed=%d", fake.dials, fake.closed)
	}
}

func TestManagerCloseClosesPools(t *testing.T) {
	fake := &countingDriver{name: "fake-pool"}
	Register(fake)
	manager := NewManager()
	ctx := context.Background()

	if _, err := manager.Get(ctx, testConfig()); err != nil {
		t.Fatal(err)
	}
	manager.Close()
	if fake.closed != 1 {
		t.Fatalf("Close must close pooled conns: closed=%d", fake.closed)
	}
}

func (conn *countingConn) Query(ctx context.Context, spec domain.QuerySpec) (domain.Result, error) {
	return domain.Result{}, nil
}
