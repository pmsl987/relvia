package driver

import (
	"context"
	"testing"
	"time"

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
func (conn *countingConn) ExecSql(ctx context.Context, statement, schema string, rowCap int) (domain.Result, error) {
	return domain.Result{}, nil
}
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

// blockingCloseConn parks inside Close — the shape a pooled
// database/sql handle has while a long query drains.
type blockingCloseConn struct {
	entered chan struct{}
	release chan struct{}
}

func (conn *blockingCloseConn) Ping(ctx context.Context) error { return nil }
func (conn *blockingCloseConn) ExecSql(ctx context.Context, statement, schema string, rowCap int) (domain.Result, error) {
	return domain.Result{}, nil
}
func (conn *blockingCloseConn) Close() error {
	close(conn.entered)
	<-conn.release
	return nil
}
func (conn *blockingCloseConn) Schemas(ctx context.Context) ([]domain.Schema, error) {
	return nil, nil
}
func (conn *blockingCloseConn) Tables(ctx context.Context, schema string) ([]domain.TableMeta, error) {
	return nil, nil
}
func (conn *blockingCloseConn) Columns(ctx context.Context, schema, table string) ([]domain.ColumnMeta, error) {
	return nil, nil
}
func (conn *blockingCloseConn) ForeignKeys(ctx context.Context, schema, table string) ([]domain.FK, error) {
	return nil, nil
}
func (conn *blockingCloseConn) AllForeignKeys(ctx context.Context) ([]domain.FK, error) {
	return nil, nil
}
func (conn *blockingCloseConn) Query(ctx context.Context, spec domain.QuerySpec) (domain.Result, error) {
	return domain.Result{}, nil
}
func (conn *blockingCloseConn) ApplyChanges(ctx context.Context, changes domain.ChangeSet) (domain.ApplyResult, error) {
	return domain.ApplyResult{}, nil
}

type blockingDriver struct{ conn *blockingCloseConn }

func (driver *blockingDriver) Name() string { return "fake-blocking" }
func (driver *blockingDriver) Connect(ctx context.Context, config domain.ConnConfig) (Conn, error) {
	return driver.conn, nil
}

// A reap whose Close parks (in-flight query on the pooled handle) must
// not hold the manager lock — a Get on another pool would otherwise
// deadlock behind it for the query's whole duration.
func TestReapClosesOutsideLock(t *testing.T) {
	conn := &blockingCloseConn{entered: make(chan struct{}), release: make(chan struct{})}
	Register(&blockingDriver{conn: conn})
	manager := NewManager()
	defer manager.Close()
	ctx := context.Background()

	config := domain.ConnConfig{
		ID: "conn-block", Driver: "fake-blocking", Host: "h", Port: 1, User: "u", Database: "d",
	}
	if _, err := manager.Get(ctx, config); err != nil {
		t.Fatal(err)
	}
	manager.entries[config.ID].lastUsed = time.Now().Add(-idleTimeout - time.Second)

	reapDone := make(chan struct{})
	go func() {
		manager.reapIdle()
		close(reapDone)
	}()
	<-conn.entered // the reaper is parked inside Close now

	got := make(chan error, 1)
	go func() {
		_, err := manager.Get(ctx, testConfig()) // a different pool
		got <- err
	}()
	select {
	case err := <-got:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Get blocked behind a reaping Close — the lock must not be held during Close")
	}

	close(conn.release)
	<-reapDone
}

func (conn *countingConn) Query(ctx context.Context, spec domain.QuerySpec) (domain.Result, error) {
	return domain.Result{}, nil
}
func (conn *countingConn) ApplyChanges(ctx context.Context, changes domain.ChangeSet) (domain.ApplyResult, error) {
	return domain.ApplyResult{}, nil
}
