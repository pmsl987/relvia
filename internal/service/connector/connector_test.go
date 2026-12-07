package connector

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
	kingfisherdriver "github.com/ykan821/kingfisher/internal/driver"
	"github.com/ykan821/kingfisher/internal/secret"
	"github.com/ykan821/kingfisher/internal/store"
)

// stubSecrets is an in-memory secret store whose Get can be scripted to
// fail, to cover the resolver's three credential branches.
type stubSecrets struct {
	values map[string]string
	getErr error
}

func newStubSecrets() *stubSecrets { return &stubSecrets{values: map[string]string{}} }

func (secrets *stubSecrets) Set(key, value string) error {
	secrets.values[key] = value
	return nil
}
func (secrets *stubSecrets) Get(key string) (string, error) {
	if secrets.getErr != nil {
		return "", secrets.getErr
	}
	value, ok := secrets.values[key]
	if !ok {
		return "", secret.ErrNotFound
	}
	return value, nil
}
func (secrets *stubSecrets) Delete(key string) error {
	delete(secrets.values, key)
	return nil
}

// captureConn exists only so captureDriver can satisfy the Conn side of
// the interface; the assertions read the captured config.
type captureConn struct{ kingfisherdriver.Conn }

func (captureConn) Ping(ctx context.Context) error { return nil }
func (captureConn) Close() error                   { return nil }
func (captureConn) Schemas(ctx context.Context) ([]domain.Schema, error) {
	return nil, nil
}
func (captureConn) Tables(ctx context.Context, schema string) ([]domain.TableMeta, error) {
	return nil, nil
}
func (captureConn) Columns(ctx context.Context, schema, table string) ([]domain.ColumnMeta, error) {
	return nil, nil
}
func (captureConn) ForeignKeys(ctx context.Context, schema, table string) ([]domain.FK, error) {
	return nil, nil
}
func (captureConn) AllForeignKeys(ctx context.Context) ([]domain.FK, error) { return nil, nil }
func (captureConn) Query(ctx context.Context, spec domain.QuerySpec) (domain.Result, error) {
	return domain.Result{}, nil
}

type captureDriver struct{ config *domain.ConnConfig }

func (driver *captureDriver) Name() string { return "fake-capture" }
func (driver *captureDriver) Connect(ctx context.Context, config domain.ConnConfig) (kingfisherdriver.Conn, error) {
	*driver.config = config
	return captureConn{}, nil
}

func newResolver(t *testing.T, secrets secret.Store) (*Resolver, *captureDriver) {
	t.Helper()
	dataDir := t.TempDir()

	storeInstance, err := store.Open(context.Background(), filepath.Join(dataDir, "kingfisher.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { storeInstance.Close() })

	captured := &domain.ConnConfig{}
	driver := &captureDriver{config: captured}
	kingfisherdriver.Register(driver)
	config := domain.ConnConfig{
		ID: "conn-r", Name: "Resolver test", Driver: "fake-capture",
		Host: "h", Port: 1, User: "u", Database: "d",
	}
	if err := storeInstance.SaveConnection(context.Background(), config); err != nil {
		t.Fatalf("seed connection: %v", err)
	}

	manager := kingfisherdriver.NewManager()
	t.Cleanup(manager.Close)
	return New(manager, storeInstance, secrets), driver
}

func TestConnectInjectsStoredCredential(t *testing.T) {
	secrets := newStubSecrets()
	if err := secrets.Set("conn-r", "stored-password"); err != nil {
		t.Fatal(err)
	}
	resolver, driver := newResolver(t, secrets)

	if _, err := resolver.Connect(context.Background(), "conn-r"); err != nil {
		t.Fatal(err)
	}
	if driver.config.Password != "stored-password" {
		t.Fatalf("stored credential must reach the driver, got %q", driver.config.Password)
	}
}

func TestConnectWithoutCredentialStaysPasswordless(t *testing.T) {
	resolver, driver := newResolver(t, newStubSecrets())

	if _, err := resolver.Connect(context.Background(), "conn-r"); err != nil {
		t.Fatal(err)
	}
	if driver.config.Password != "" {
		t.Fatalf("missing credential must connect passwordless, got %q", driver.config.Password)
	}
}

func TestConnectSurfacesSecretStoreFailure(t *testing.T) {
	secrets := &stubSecrets{getErr: errors.New("backend down")}
	resolver, _ := newResolver(t, secrets)

	_, err := resolver.Connect(context.Background(), "conn-r")
	var domainErr *domain.Error
	if !errors.As(err, &domainErr) || domainErr.Code != domain.ErrCodeConnCredential {
		t.Fatalf("want conn.credential_unavailable, got %v", err)
	}
}

func (conn captureConn) PlanStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft) (domain.StructurePlan, error) {
	return domain.StructurePlan{}, nil
}

func (conn captureConn) ReadStructureSnapshot(ctx context.Context, schema, table string) (domain.StructureSnapshot, error) {
	return domain.StructureSnapshot{}, nil
}

func (conn captureConn) ApplyStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft, confirmHash string) (domain.StructureApplyResult, error) {
	return domain.StructureApplyResult{}, nil
}
