package query

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
	kingfisherdriver "github.com/ykan821/kingfisher/internal/driver"
	"github.com/ykan821/kingfisher/internal/secret"
	"github.com/ykan821/kingfisher/internal/service/connector"
	"github.com/ykan821/kingfisher/internal/store"
)

// The happy paths of Exec are covered end-to-end by the transport
// tests (query.exec over the wire); the one property only this package
// can witness is cancellation actually reaching the connection.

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

func (conn *blockingConn) Export(ctx context.Context, spec domain.QuerySpec, format, path string, options domain.ExportOptions) (domain.ExportResult, error) {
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
	conn kingfisherdriver.Conn
}

func (driver *scriptableDriver) Name() string { return driver.name }
func (driver *scriptableDriver) Connect(ctx context.Context, config domain.ConnConfig) (kingfisherdriver.Conn, error) {
	return driver.conn, nil
}

func newTestService(t *testing.T, conn kingfisherdriver.Conn) *Service {
	t.Helper()
	dataDir := t.TempDir()

	storeInstance, err := store.Open(context.Background(), filepath.Join(dataDir, "kingfisher.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { storeInstance.Close() })

	driverName := "fake-query-" + t.Name()
	kingfisherdriver.Register(&scriptableDriver{name: driverName, conn: conn})
	config := domain.ConnConfig{
		ID: "conn-q", Name: "Query test", Driver: driverName,
		Host: "h", Port: 1, User: "u", Database: "d",
	}
	if err := storeInstance.SaveConnection(context.Background(), config); err != nil {
		t.Fatalf("seed connection: %v", err)
	}

	manager := kingfisherdriver.NewManager()
	t.Cleanup(manager.Close)
	secrets, err := secret.OpenMasterPassword(filepath.Join(dataDir, "secrets.bin"), "test-passphrase")
	if err != nil {
		t.Fatalf("open secrets: %v", err)
	}
	return New(connector.New(manager, storeInstance, secrets))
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
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled query must surface context.Canceled, got %v", err)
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
				Updates:   []domain.RowUpdate{{KeyValues: []any{1}, Sets: []domain.CellChange{{Column: "name", Value: "x"}}}},
			},
		})
		done <- err
	}()

	<-entered // the transaction holds the connection; cancel from the outside
	if _, err := service.Cancel(ctx, CancelRequest{QueryID: "apply-1"}); err != nil {
		t.Fatal(err)
	}
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled apply must surface context.Canceled, got %v", err)
	}
}

// TestExportRequestDecode pins the wire shape of query.export: the
// request embeds QuerySpec, whose own decoder would swallow the whole
// payload — the override must keep Format, Path, and Options.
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
