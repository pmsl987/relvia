package query

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ykan821/relvia/internal/domain"
	relviadriver "github.com/ykan821/relvia/internal/driver"
	"github.com/ykan821/relvia/internal/exportdownloads"
	"github.com/ykan821/relvia/internal/exportprogress"
	"github.com/ykan821/relvia/internal/secret"
	"github.com/ykan821/relvia/internal/service/cancel"
	"github.com/ykan821/relvia/internal/service/connector"
	"github.com/ykan821/relvia/internal/store"
)

// The happy paths of Exec are covered end-to-end by the transport
// tests (query.exec over the wire); the one property only this package
// can observe is cancellation actually reaching the connection.

// blockingConn parks inside Query until its context is cancelled.
type blockingConn struct {
	entered chan struct{}
}

func (conn *blockingConn) Ping(ctx context.Context) error { return nil }
func (conn *blockingConn) Close() error                   { return nil }
func (conn *blockingConn) Schemas(ctx context.Context) ([]domain.Schema, error) {
	return nil, nil
}
func (conn *blockingConn) Tables(ctx context.Context, schema string) ([]domain.TableMeta, error) {
	return nil, nil
}
func (conn *blockingConn) Columns(ctx context.Context, schema, table string) ([]domain.ColumnMeta, error) {
	return nil, nil
}
func (conn *blockingConn) TableInfo(ctx context.Context, schema, table string) (domain.TableInfo, error) {
	return domain.TableInfo{}, nil
}
func (conn *blockingConn) ForeignKeys(ctx context.Context, schema, table string) ([]domain.FK, error) {
	return nil, nil
}
func (conn *blockingConn) AllForeignKeys(ctx context.Context) ([]domain.FK, error) {
	return nil, nil
}
func (conn *blockingConn) TableNames(ctx context.Context) ([]domain.TableName, error) {
	return nil, nil
}

func (conn *blockingConn) Export(ctx context.Context, spec domain.QuerySpec, format, path string, options domain.ExportOptions, progress func(int64)) (domain.ExportResult, error) {
	close(conn.entered)
	<-ctx.Done()
	return domain.ExportResult{}, ctx.Err()
}
func (conn *blockingConn) Query(ctx context.Context, spec domain.QuerySpec) (domain.Result, error) {
	close(conn.entered)
	<-ctx.Done()
	return domain.Result{}, ctx.Err()
}
func (conn *blockingConn) ExecSql(ctx context.Context, statement, schema string, rowCap int) (domain.Result, error) {
	close(conn.entered)
	<-ctx.Done()
	return domain.Result{}, ctx.Err()
}
func (conn *blockingConn) ApplyChanges(ctx context.Context, changes domain.ChangeSet) (domain.ApplyResult, error) {
	close(conn.entered)
	<-ctx.Done()
	return domain.ApplyResult{}, ctx.Err()
}

// scriptableDriver hands out one fixed conn; the name is unique per
// test so global registrations never collide.
type scriptableDriver struct {
	name string
	conn relviadriver.Conn
}

func (driver *scriptableDriver) Name() string { return driver.name }
func (driver *scriptableDriver) Connect(ctx context.Context, config domain.ConnConfig) (relviadriver.Conn, error) {
	return driver.conn, nil
}

func newTestService(t *testing.T, conn relviadriver.Conn) *Service {
	t.Helper()
	dataDir := t.TempDir()

	storeInstance, err := store.Open(context.Background(), filepath.Join(dataDir, "relvia.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { storeInstance.Close() })

	driverName := "fake-query-" + t.Name()
	relviadriver.Register(&scriptableDriver{name: driverName, conn: conn})
	config := domain.ConnConfig{
		ID: "conn-q", Name: "Query test", Driver: driverName,
		Host: "h", Port: 1, User: "u", Database: "d",
	}
	if err := storeInstance.SaveConnection(context.Background(), config); err != nil {
		t.Fatalf("seed connection: %v", err)
	}

	manager := relviadriver.NewManager()
	t.Cleanup(manager.Close)
	secrets, err := secret.OpenMasterPassword(filepath.Join(dataDir, "secrets.bin"), "test-passphrase")
	if err != nil {
		t.Fatalf("open secrets: %v", err)
	}
	return New(connector.New(manager, storeInstance, secrets), cancel.New())
}

func TestCancelAbortsInFlightQuery(t *testing.T) {
	entered := make(chan struct{})
	service := newTestService(t, &blockingConn{entered: entered})
	ctx := context.Background()

	done := make(chan error, 1)
	go func() {
		_, err := service.Exec(ctx, ExecRequest{
			QuerySpec: domain.QuerySpec{ConnID: "conn-q", QueryID: "q-1"},
		})
		done <- err
	}()

	<-entered // the query holds the connection; cancel from the outside
	if _, err := service.Cancel(ctx, CancelRequest{QueryID: "q-1"}); err != nil {
		t.Fatal(err)
	}
	err := <-done
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeQueryCancelled {
		t.Fatalf("cancelled query must surface query.cancelled, got %v", err)
	}
}

func TestCancelAbortsInFlightApply(t *testing.T) {
	entered := make(chan struct{})
	service := newTestService(t, &blockingConn{entered: entered})
	ctx := context.Background()

	done := make(chan error, 1)
	go func() {
		_, err := service.ApplyChanges(ctx, ApplyChangesRequest{
			ConnID:  "conn-q",
			QueryID: "apply-1",
			ChangeSet: domain.ChangeSet{
				KeyColumns: []string{"id"},
				Updates:    []domain.RowUpdate{{KeyValues: []any{1}, Sets: []domain.CellChange{{Column: "name", Value: "x"}}}},
			},
		})
		done <- err
	}()

	<-entered // the transaction holds the connection; cancel from the outside
	if _, err := service.Cancel(ctx, CancelRequest{QueryID: "apply-1"}); err != nil {
		t.Fatal(err)
	}
	err := <-done
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeQueryCancelled {
		t.Fatalf("cancelled apply must surface query.cancelled, got %v", err)
	}
}

// A deadline is the server's own cancellation — it follows the same
// coded contract, not the internal fallback.
func TestDeadlineExceededSurfacesCancelled(t *testing.T) {
	err := cancel.CancellationError(context.DeadlineExceeded)
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeQueryCancelled {
		t.Fatalf("deadline exceeded must surface query.cancelled, got %v", err)
	}
}

// The registry slot is exclusive: a second call reusing an in-flight
// query_id refuses outright, and the first call stays cancellable.
func TestDuplicateQueryIdRefused(t *testing.T) {
	entered := make(chan struct{})
	service := newTestService(t, &blockingConn{entered: entered})
	ctx := context.Background()

	done := make(chan error, 1)
	go func() {
		_, err := service.Exec(ctx, ExecRequest{
			QuerySpec: domain.QuerySpec{ConnID: "conn-q", QueryID: "q-dup"},
		})
		done <- err
	}()
	<-entered

	_, err := service.Exec(ctx, ExecRequest{
		QuerySpec: domain.QuerySpec{ConnID: "conn-q", QueryID: "q-dup"},
	})
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeQueryIdConflict {
		t.Fatalf("duplicate query_id must refuse with query.id_conflict, got %v", err)
	}

	if _, err := service.Cancel(ctx, CancelRequest{QueryID: "q-dup"}); err != nil {
		t.Fatal(err)
	}
	err = <-done
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeQueryCancelled {
		t.Fatalf("the first call must stay cancellable, got %v", err)
	}
}

// countingConn commits every apply instantly and counts executions —
// the fake for idempotency replay, where the interesting property is
// how often the connection was reached at all.
type countingConn struct {
	calls       int
	applyResult domain.ApplyResult
}

func (conn *countingConn) Ping(ctx context.Context) error { return nil }
func (conn *countingConn) Close() error                   { return nil }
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
func (conn *countingConn) ForeignKeys(ctx context.Context, schema, table string) ([]domain.FK, error) {
	return nil, nil
}
func (conn *countingConn) AllForeignKeys(ctx context.Context) ([]domain.FK, error) {
	return nil, nil
}
func (conn *countingConn) TableNames(ctx context.Context) ([]domain.TableName, error) {
	return nil, nil
}
func (conn *countingConn) Export(ctx context.Context, spec domain.QuerySpec, format, path string, options domain.ExportOptions, progress func(int64)) (domain.ExportResult, error) {
	return domain.ExportResult{}, nil
}
func (conn *countingConn) Query(ctx context.Context, spec domain.QuerySpec) (domain.Result, error) {
	return domain.Result{}, nil
}
func (conn *countingConn) ExecSql(ctx context.Context, statement, schema string, rowCap int) (domain.Result, error) {
	return domain.Result{}, nil
}
func (conn *countingConn) ApplyChanges(ctx context.Context, changes domain.ChangeSet) (domain.ApplyResult, error) {
	conn.calls++
	return conn.applyResult, nil
}

func TestApplyBatchIDReplaysCommittedResult(t *testing.T) {
	conn := &countingConn{applyResult: domain.ApplyResult{
		InsertedRows: 2, InsertedKeys: []any{float64(7), float64(8)},
	}}
	service := newTestService(t, conn)
	ctx := context.Background()

	request := ApplyChangesRequest{
		ConnID: "conn-q",
		ChangeSet: domain.ChangeSet{
			Schema: "s", Table: "t", KeyColumns: []string{"id"}, BatchID: "batch-1",
			Inserts: []domain.RowInsert{{
				Values: []domain.CellChange{{Column: "name", Value: "x"}},
			}},
		},
	}

	first, err := service.ApplyChanges(ctx, request)
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	if conn.calls != 1 || first.InsertedRows != 2 {
		t.Fatalf("first apply must execute once: calls=%d result=%+v", conn.calls, first)
	}

	// The retry after a lost response replays the stored result — the
	// INSERT batch must not execute a second time.
	second, err := service.ApplyChanges(ctx, request)
	if err != nil {
		t.Fatalf("replay: %v", err)
	}
	if conn.calls != 1 {
		t.Fatalf("same batch id must not re-execute: calls=%d", conn.calls)
	}
	if second.InsertedRows != first.InsertedRows || len(second.InsertedKeys) != len(first.InsertedKeys) {
		t.Fatalf("replay must return the committed result: %+v vs %+v", second, first)
	}

	// A new batch id is a new batch — it executes.
	request.BatchID = "batch-2"
	if _, err := service.ApplyChanges(ctx, request); err != nil {
		t.Fatalf("second batch: %v", err)
	}
	if conn.calls != 2 {
		t.Fatalf("a distinct batch id must execute: calls=%d", conn.calls)
	}
}

// gatedConn parks inside ApplyChanges until released — the fake for
// the in-flight replay window, where a same-id retry arrives while
// the first transaction still runs. fail makes every attempt roll
// back.
type gatedConn struct {
	entered chan struct{}
	release chan struct{}
	fail    bool
	calls   int
}

func (conn *gatedConn) Ping(ctx context.Context) error { return nil }
func (conn *gatedConn) Close() error                   { return nil }
func (conn *gatedConn) Schemas(ctx context.Context) ([]domain.Schema, error) {
	return nil, nil
}
func (conn *gatedConn) Tables(ctx context.Context, schema string) ([]domain.TableMeta, error) {
	return nil, nil
}
func (conn *gatedConn) Columns(ctx context.Context, schema, table string) ([]domain.ColumnMeta, error) {
	return nil, nil
}
func (conn *gatedConn) TableInfo(ctx context.Context, schema, table string) (domain.TableInfo, error) {
	return domain.TableInfo{}, nil
}
func (conn *gatedConn) ForeignKeys(ctx context.Context, schema, table string) ([]domain.FK, error) {
	return nil, nil
}
func (conn *gatedConn) AllForeignKeys(ctx context.Context) ([]domain.FK, error) {
	return nil, nil
}
func (conn *gatedConn) TableNames(ctx context.Context) ([]domain.TableName, error) {
	return nil, nil
}
func (conn *gatedConn) Export(ctx context.Context, spec domain.QuerySpec, format, path string, options domain.ExportOptions, progress func(int64)) (domain.ExportResult, error) {
	return domain.ExportResult{}, nil
}
func (conn *gatedConn) Query(ctx context.Context, spec domain.QuerySpec) (domain.Result, error) {
	return domain.Result{}, nil
}
func (conn *gatedConn) ExecSql(ctx context.Context, statement, schema string, rowCap int) (domain.Result, error) {
	return domain.Result{}, nil
}
func (conn *gatedConn) ApplyChanges(ctx context.Context, changes domain.ChangeSet) (domain.ApplyResult, error) {
	conn.calls++
	conn.entered <- struct{}{}
	<-conn.release
	if conn.fail {
		return domain.ApplyResult{}, errors.New("rolled back")
	}
	return domain.ApplyResult{InsertedRows: 2}, nil
}

func TestApplyBatchIDRetryInFlightWaitsAndReplays(t *testing.T) {
	conn := &gatedConn{entered: make(chan struct{}, 4), release: make(chan struct{})}
	service := newTestService(t, conn)
	ctx := context.Background()
	request := ApplyChangesRequest{
		ConnID: "conn-q",
		ChangeSet: domain.ChangeSet{
			Schema: "s", Table: "t", KeyColumns: []string{"id"}, BatchID: "batch-1",
			Inserts: []domain.RowInsert{{
				Values: []domain.CellChange{{Column: "name", Value: "x"}},
			}},
		},
	}

	outcomes := make(chan domain.ApplyResult, 2)
	for range []int{0, 1} {
		go func() {
			result, err := service.ApplyChanges(ctx, request)
			if err != nil {
				t.Errorf("apply: %v", err)
			}
			outcomes <- result
		}()
	}

	<-conn.entered // the first transaction holds the connection; the retry parks on the in-flight slot
	close(conn.release)

	for i := 0; i < 2; i++ {
		if result := <-outcomes; result.InsertedRows != 2 {
			t.Fatalf("both requests must see the committed result: %+v", result)
		}
	}
	if conn.calls != 1 {
		t.Fatalf("a same-id retry arriving mid-flight must wait, not execute: calls=%d", conn.calls)
	}
}

func TestApplyBatchIDRetryAfterRollbackExecutes(t *testing.T) {
	conn := &gatedConn{entered: make(chan struct{}, 4), release: make(chan struct{}), fail: true}
	// Sequential attempts: release up front — a closed channel unblocks
	// every park, so both calls run to their rollback immediately.
	close(conn.release)
	service := newTestService(t, conn)
	ctx := context.Background()
	request := ApplyChangesRequest{
		ConnID: "conn-q",
		ChangeSet: domain.ChangeSet{
			Schema: "s", Table: "t", KeyColumns: []string{"id"}, BatchID: "batch-1",
			Updates: []domain.RowUpdate{{
				KeyValues: []any{1}, Sets: []domain.CellChange{{Column: "name", Value: "x"}},
			}},
		},
	}

	if _, err := service.ApplyChanges(ctx, request); err == nil {
		t.Fatal("first attempt must fail")
	}
	if _, err := service.ApplyChanges(ctx, request); err == nil {
		t.Fatal("second attempt must fail too (the fake always rolls back)")
	}
	if conn.calls != 2 {
		t.Fatalf("a rolled-back batch must free its id for a real retry: calls=%d", conn.calls)
	}
}

// TestExportRequestDecode pins the wire shape of query.export: the
// request embeds QuerySpec, whose own decoder would consume the whole
// payload — the override must keep Format, Path, and Options.
// TestExportTempMode pins the browser channel: an empty path exports
// into the server's temp space, the result carries the one-shot
// download token, and consuming the token hands over the file once.
// pathEchoConn echoes the target path back as the written file — the
// temp-mode assertions need the echo, not the gatedConn's empty result.
type pathEchoConn struct {
	gatedConn
}

func (conn *pathEchoConn) Export(ctx context.Context, spec domain.QuerySpec, format, path string, options domain.ExportOptions, progress func(int64)) (domain.ExportResult, error) {
	return domain.ExportResult{Path: path}, nil
}

func TestExportTempMode(t *testing.T) {
	service := newTestService(t, &pathEchoConn{gatedConn{}})
	exportprogress.Create("exp1")
	defer exportprogress.Delete("exp1")

	result, err := service.Export(context.Background(), ExportRequest{
		QuerySpec:  domain.QuerySpec{ConnID: "conn-q", Schema: "app", Table: "users", QueryID: "exp1"},
		exportTail: exportTail{Format: "csv", Filename: "users.csv"},
	})
	if err != nil {
		t.Fatalf("temp export: %v", err)
	}
	if result.Download == "" || filepath.ToSlash(result.Download)[:len("/export/download?token=")] != "/export/download?token=" {
		t.Fatalf("temp export must carry the download token, got %q", result.Download)
	}
	if !strings.Contains(filepath.ToSlash(result.Path), "relvia-export") {
		t.Fatalf("temp export must land in the server's export temp dir, got %q", result.Path)
	}

	path, filename, ok := exportdownloads.Take(tokenOf(result.Download))
	if !ok || filename != "users.csv" {
		t.Fatalf("the token must hand over the file once, got %q %q %v", path, filename, ok)
	}
	if _, _, again := exportdownloads.Take(tokenOf(result.Download)); again {
		t.Fatal("a consumed token must not serve twice")
	}
	os.Remove(path)
}

// tokenOf pulls the token out of a /export/download?token= URL.
func tokenOf(download string) string {
	_, query, _ := strings.Cut(download, "?")
	_, value, _ := strings.Cut(query, "=")
	return value
}

// parkingExportConn parks inside Export until released — the fixture
// for holding every concurrency gate slot open. entered is a signal
// only: the test consumes it to confirm the runs reached their
// exports, so the fixture never drains it back.
type parkingExportConn struct {
	gatedConn
	entered chan struct{}
	release chan struct{}
}

func (conn *parkingExportConn) Export(ctx context.Context, spec domain.QuerySpec, format, path string, options domain.ExportOptions, progress func(int64)) (domain.ExportResult, error) {
	conn.entered <- struct{}{}
	select {
	case <-conn.release:
		return domain.ExportResult{Path: path}, nil
	case <-ctx.Done():
		return domain.ExportResult{}, ctx.Err()
	}
}

// TestExportConcurrencyGate pins the resource gate (spec-api §8): four
// runs fill the gate, the fifth rejects with export.busy, and released
// slots accept new runs again.
func TestExportConcurrencyGate(t *testing.T) {
	conn := &parkingExportConn{entered: make(chan struct{}, exportConcurrencyLimit), release: make(chan struct{})}
	service := newTestService(t, conn)

	run := func(queryID string) chan error {
		done := make(chan error, 1)
		go func() {
			_, err := service.Export(context.Background(), ExportRequest{
				QuerySpec:  domain.QuerySpec{ConnID: "conn-q", Schema: "app", Table: "users", QueryID: queryID},
				exportTail: exportTail{Format: "csv", Path: filepath.Join(t.TempDir(), queryID+".csv")},
			})
			done <- err
		}()
		return done
	}

	runs := make([]chan error, 0, exportConcurrencyLimit)
	for index := 1; index <= exportConcurrencyLimit; index++ {
		runs = append(runs, run(fmt.Sprintf("gate-%d", index)))
	}
	for index := 0; index < exportConcurrencyLimit; index++ {
		select {
		case <-conn.entered:
		case <-time.After(5 * time.Second):
			t.Fatal("the gate runs never reached their exports")
		}
	}

	_, err := service.Export(context.Background(), ExportRequest{
		QuerySpec:  domain.QuerySpec{ConnID: "conn-q", Schema: "app", Table: "users", QueryID: "gate-full"},
		exportTail: exportTail{Format: "csv", Path: filepath.Join(t.TempDir(), "full.csv")},
	})
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeExportBusy {
		t.Fatalf("a full gate must reject with export.busy, got %v", err)
	}

	close(conn.release)
	for index, done := range runs {
		if runErr := <-done; runErr != nil {
			t.Fatalf("gate run %d: %v", index+1, runErr)
		}
	}

	// A released slot accepts a new run — the gate must not leak.
	if _, err := service.Export(context.Background(), ExportRequest{
		QuerySpec:  domain.QuerySpec{ConnID: "conn-q", Schema: "app", Table: "users", QueryID: "gate-next"},
		exportTail: exportTail{Format: "csv", Path: filepath.Join(t.TempDir(), "next.csv")},
	}); err != nil {
		t.Fatalf("a released slot must accept a new run: %v", err)
	}
}

func TestExportRequestDecode(t *testing.T) {
	payload := []byte(`{"conn_id":"c1","schema":"s","table":"t","format":"csv","path":"C:/x.csv","order":[{"column":"id","dir":"asc"}],"options":{"delimiter":";","null_literal":"NULL"}}`)
	var request ExportRequest
	if err := json.Unmarshal(payload, &request); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if request.Format != "csv" || request.Path != "C:/x.csv" || request.ConnID != "c1" {
		t.Fatalf("fields lost: format=%q path=%q conn=%q", request.Format, request.Path, request.ConnID)
	}
	if request.Options.Delimiter != ";" || request.Options.NullLiteral != "NULL" {
		t.Fatalf("options lost: %+v", request.Options)
	}
}

// TestExportProgressContract pins the progress read: an unknown or
// finished id answers the zero progress and not running, an in-flight
// id reports its written count and running, and a deleted counter
// reads as the no-op zero again.
func TestExportProgressContract(t *testing.T) {
	service := &Service{cancels: cancel.New(), leases: newLeases()}
	if progress, err := service.ExportProgress(context.Background(), CancelRequest{QueryID: "unknown"}); err != nil || progress.RowsWritten != 0 || progress.Running {
		t.Fatalf("unknown id must be the zero no-op, got %+v %v", progress, err)
	}

	exportprogress.Create("inflight")
	counter := exportprogress.Counter("inflight")
	if counter == nil {
		t.Fatal("the created counter must resolve")
	}
	counter.Add(42)
	if got := exportprogress.Get("inflight"); got != 42 {
		t.Fatalf("the counter must carry the written rows, got %d", got)
	}
	exportprogress.Delete("inflight")
	if got := exportprogress.Get("inflight"); got != 0 {
		t.Fatalf("a deleted counter must read the no-op zero, got %d", got)
	}
	if got := exportprogress.Get("never-created"); got != 0 {
		t.Fatalf("an unknown id must read the no-op zero, got %d", got)
	}

	exportprogress.Create("inflight")
	defer exportprogress.Delete("inflight")
	if !service.cancels.Register("inflight", func() {}) {
		t.Fatal("register the fixture id")
	}
	defer service.cancels.Unregister("inflight")

	progress, err := service.ExportProgress(context.Background(), CancelRequest{QueryID: "inflight"})
	if err != nil || progress.RowsWritten != 0 || !progress.Running {
		t.Fatalf("in-flight id must report running, got %+v %v", progress, err)
	}
}

func (conn *blockingConn) PlanStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft) (domain.StructurePlan, error) {
	return domain.StructurePlan{}, nil
}

func (conn *blockingConn) ReadStructureSnapshot(ctx context.Context, schema, table string) (domain.StructureSnapshot, error) {
	return domain.StructureSnapshot{}, nil
}

func (conn *blockingConn) ApplyStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft, confirmHash string) (domain.StructureApplyResult, error) {
	return domain.StructureApplyResult{}, nil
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

func (conn *gatedConn) PlanStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft) (domain.StructurePlan, error) {
	return domain.StructurePlan{}, nil
}

func (conn *gatedConn) ReadStructureSnapshot(ctx context.Context, schema, table string) (domain.StructureSnapshot, error) {
	return domain.StructureSnapshot{}, nil
}

func (conn *gatedConn) ApplyStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft, confirmHash string) (domain.StructureApplyResult, error) {
	return domain.StructureApplyResult{}, nil
}
