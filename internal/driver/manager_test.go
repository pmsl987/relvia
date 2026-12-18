package driver

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/ykan821/relvia/internal/domain"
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
func (conn *countingConn) Close() error { conn.driver.closed++; return nil }
func (conn *countingConn) Schemas(ctx context.Context) ([]domain.Schema, error) {
	return nil, nil
}
func (conn *countingConn) Tables(ctx context.Context, schema string) ([]domain.TableMeta, error) {
	return nil, nil
}
func (conn *countingConn) Columns(ctx context.Context, schema, table string) ([]domain.ColumnMeta, error) {
	return nil, nil
}
func (conn *countingConn) TableInfo(ctx context.Context, schema, table string) (domain.TableInfo, error) {
	return domain.TableInfo{}, nil
}
func (conn *countingConn) AllForeignKeys(ctx context.Context) ([]domain.FK, error) {
	return nil, nil
}
func (conn *countingConn) TableNames(ctx context.Context) ([]domain.TableName, error) {
	return nil, nil
}

func (conn *countingConn) ForeignKeys(ctx context.Context, schema, table string) ([]domain.FK, error) {
	return nil, nil
}

func (conn *countingConn) Export(ctx context.Context, spec domain.QuerySpec, format, path string, options domain.ExportOptions, progress func(int64)) (domain.ExportResult, error) {
	return domain.ExportResult{}, nil
}

func testConfig() domain.ConnConfig {
	return domain.ConnConfig{
		ID: "conn-1", Driver: "fake-pool", Host: "h", Port: 1, User: "u", Database: "d", Password: "p",
	}
}

func TestManagerReusesPool(t *testing.T) {
	fake := &countingDriver{name: "fake-pool"}
	Register(fake)
	manager := NewManager(nil)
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
	manager := NewManager(nil)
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
	manager := NewManager(nil)
	ctx := context.Background()

	if _, err := manager.Get(ctx, testConfig()); err != nil {
		t.Fatal(err)
	}
	manager.Close()
	if fake.closed != 1 {
		t.Fatalf("Close must close pooled conns: closed=%d", fake.closed)
	}
}

// closeSignalConn reports Close through a channel — Remove tears down in
// the background, so tests need an observable signal.
type closeSignalConn struct {
	Conn
	closed chan struct{}
}

func (conn *closeSignalConn) Close() error {
	close(conn.closed)
	return nil
}

type signalDriver struct{ conn *closeSignalConn }

func (driver *signalDriver) Name() string { return "fake-signal" }
func (driver *signalDriver) Connect(ctx context.Context, config domain.ConnConfig) (Conn, error) {
	return driver.conn, nil
}

// Remove must drop the entry synchronously and close its connection in
// the background; a missing id is a no-op.
func TestManagerRemoveClosesPool(t *testing.T) {
	conn := &closeSignalConn{closed: make(chan struct{})}
	Register(&signalDriver{conn: conn})
	manager := NewManager(nil)
	defer manager.Close()
	ctx := context.Background()

	config := domain.ConnConfig{ID: "conn-rm", Driver: "fake-signal", Host: "h", Port: 1, User: "u"}
	if _, err := manager.Get(ctx, config); err != nil {
		t.Fatal(err)
	}

	manager.Remove("missing-id") // no-op
	manager.Remove(config.ID)
	if _, ok := manager.entries[config.ID]; ok {
		t.Fatal("Remove must drop the pool entry")
	}
	select {
	case <-conn.closed:
	case <-time.After(2 * time.Second):
		t.Fatal("Remove must close the pooled connection")
	}
}

// Pools whose ID the tracker no longer reports are reaped even while
// fresh; a tracked id keeps its pool.
func TestReapRemovesUntrackedPools(t *testing.T) {
	conn := &closeSignalConn{closed: make(chan struct{})}
	Register(&signalDriver{conn: conn})
	tracked := map[string]struct{}{"conn-x": {}}
	manager := NewManager(func(ctx context.Context) (map[string]struct{}, error) {
		return tracked, nil
	})
	defer manager.Close()
	ctx := context.Background()

	config := domain.ConnConfig{ID: "conn-x", Driver: "fake-signal", Host: "h", Port: 1, User: "u"}
	if _, err := manager.Get(ctx, config); err != nil {
		t.Fatal(err)
	}

	manager.reapUntracked()
	if _, ok := manager.entries[config.ID]; !ok {
		t.Fatal("a tracked id must keep its pool")
	}

	delete(tracked, config.ID) // the config row is gone now
	manager.reapUntracked()
	if _, ok := manager.entries[config.ID]; ok {
		t.Fatal("an untracked id must be reaped")
	}
	select {
	case <-conn.closed:
	case <-time.After(2 * time.Second):
		t.Fatal("reaping must close the untracked connection")
	}
}

// A failing tracker lookup must not read as "nothing is tracked".
func TestReapKeepsPoolsWhenTrackerFails(t *testing.T) {
	fake := &countingDriver{name: "fake-pool"}
	Register(fake)
	manager := NewManager(func(ctx context.Context) (map[string]struct{}, error) {
		return nil, errors.New("store busy")
	})
	defer manager.Close()
	ctx := context.Background()

	if _, err := manager.Get(ctx, testConfig()); err != nil {
		t.Fatal(err)
	}
	manager.reapUntracked()
	if _, ok := manager.entries[testConfig().ID]; !ok {
		t.Fatal("a tracker failure must keep the pools")
	}
	if fake.closed != 0 {
		t.Fatal("a tracker failure must not close anything")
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
func (conn *blockingCloseConn) TableInfo(ctx context.Context, schema, table string) (domain.TableInfo, error) {
	return domain.TableInfo{}, nil
}
func (conn *blockingCloseConn) ForeignKeys(ctx context.Context, schema, table string) ([]domain.FK, error) {
	return nil, nil
}
func (conn *blockingCloseConn) AllForeignKeys(ctx context.Context) ([]domain.FK, error) {
	return nil, nil
}
func (conn *blockingCloseConn) TableNames(ctx context.Context) ([]domain.TableName, error) {
	return nil, nil
}
func (conn *blockingCloseConn) Query(ctx context.Context, spec domain.QuerySpec) (domain.Result, error) {
	return domain.Result{}, nil
}
func (conn *blockingCloseConn) ApplyChanges(ctx context.Context, changes domain.ChangeSet) (domain.ApplyResult, error) {
	return domain.ApplyResult{}, nil
}
func (conn *blockingCloseConn) Export(ctx context.Context, spec domain.QuerySpec, format, path string, options domain.ExportOptions, progress func(int64)) (domain.ExportResult, error) {
	return domain.ExportResult{}, nil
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
	manager := NewManager(nil)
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

func (conn *countingConn) PlanStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft) (domain.StructurePlan, error) {
	return domain.StructurePlan{}, nil
}

func (conn *countingConn) ReadStructureSnapshot(ctx context.Context, schema, table string) (domain.StructureSnapshot, error) {
	return domain.StructureSnapshot{}, nil
}

func (conn *countingConn) ApplyStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft, confirmHash string) (domain.StructureApplyResult, error) {
	return domain.StructureApplyResult{}, nil
}

func (conn *blockingCloseConn) PlanStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft) (domain.StructurePlan, error) {
	return domain.StructurePlan{}, nil
}

func (conn *blockingCloseConn) ReadStructureSnapshot(ctx context.Context, schema, table string) (domain.StructureSnapshot, error) {
	return domain.StructureSnapshot{}, nil
}

func (conn *blockingCloseConn) ApplyStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft, confirmHash string) (domain.StructureApplyResult, error) {
	return domain.StructureApplyResult{}, nil
}
