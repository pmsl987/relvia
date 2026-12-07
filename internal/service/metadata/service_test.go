package metadata

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
	kingfisherdriver "github.com/ykan821/kingfisher/internal/driver"
	"github.com/ykan821/kingfisher/internal/secret"
	"github.com/ykan821/kingfisher/internal/service/connector"
	"github.com/ykan821/kingfisher/internal/store"
)

// recordingConn remembers the arguments of the call under test — the
// service is a thin forwarder, so argument order and pass-through are
// exactly what needs asserting. One method stands in for the four:
// they share the same forwarding shape.
type recordingConn struct {
	kingfisherdriver.Conn
	columns [][2]string
}

func (conn *recordingConn) Ping(ctx context.Context) error { return nil }
func (conn *recordingConn) Close() error                   { return nil }
func (conn *recordingConn) Schemas(ctx context.Context) ([]domain.Schema, error) {
	return []domain.Schema{{Name: "shop"}}, nil
}
func (conn *recordingConn) Tables(ctx context.Context, schema string) ([]domain.TableMeta, error) {
	return []domain.TableMeta{{Name: "users"}}, nil
}
func (conn *recordingConn) Columns(ctx context.Context, schema, table string) ([]domain.ColumnMeta, error) {
	conn.columns = append(conn.columns, [2]string{schema, table})
	return []domain.ColumnMeta{{Name: "id"}}, nil
}
func (conn *recordingConn) ForeignKeys(ctx context.Context, schema, table string) ([]domain.FK, error) {
	return []domain.FK{{Name: "fk_users_tenant"}}, nil
}
func (conn *recordingConn) AllForeignKeys(ctx context.Context) ([]domain.FK, error) {
	return nil, nil
}
func (conn *recordingConn) Query(ctx context.Context, spec domain.QuerySpec) (domain.Result, error) {
	return domain.Result{}, nil
}

type recordingDriver struct{ conn *recordingConn }

func (driver *recordingDriver) Name() string { return "fake-meta" }
func (driver *recordingDriver) Connect(ctx context.Context, config domain.ConnConfig) (kingfisherdriver.Conn, error) {
	return driver.conn, nil
}

func newTestService(t *testing.T, conn *recordingConn) *Service {
	t.Helper()
	dataDir := t.TempDir()

	storeInstance, err := store.Open(context.Background(), filepath.Join(dataDir, "kingfisher.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { storeInstance.Close() })

	kingfisherdriver.Register(&recordingDriver{conn: conn})
	config := domain.ConnConfig{
		ID: "conn-meta", Name: "Metadata test", Driver: "fake-meta",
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

func TestColumnsForwardsTable(t *testing.T) {
	conn := &recordingConn{}
	service := newTestService(t, conn)

	columns, err := service.Columns(context.Background(), domain.ColumnRequest{
		ConnectionID: "conn-meta", Schema: "shop", Table: "users",
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(columns) != 1 || columns[0].Name != "id" {
		t.Fatalf("columns must pass through: %+v", columns)
	}
	if len(conn.columns) != 1 || conn.columns[0] != [2]string{"shop", "users"} {
		t.Fatalf("schema and table must be forwarded: %+v", conn.columns)
	}
}

func (conn *recordingConn) PlanStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft) (domain.StructurePlan, error) {
	return domain.StructurePlan{}, nil
}

func (conn *recordingConn) ReadStructureSnapshot(ctx context.Context, schema, table string) (domain.StructureSnapshot, error) {
	return domain.StructureSnapshot{}, nil
}

func (conn *recordingConn) ApplyStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft, confirmHash string) (domain.StructureApplyResult, error) {
	return domain.StructureApplyResult{}, nil
}
