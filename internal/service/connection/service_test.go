package connection

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/ykan821/relvia/internal/domain"
	relviadriver "github.com/ykan821/relvia/internal/driver"
	"github.com/ykan821/relvia/internal/secret"
	"github.com/ykan821/relvia/internal/store"
)

// fakeConn satisfies driver.Conn without touching the network.
type fakeConn struct{ relviadriver.Conn }

func (fakeConn) Ping(ctx context.Context) error { return nil }
func (fakeConn) Close() error                   { return nil }

func (fakeConn) Schemas(ctx context.Context) ([]domain.Schema, error) {
	return nil, nil
}
func (fakeConn) Tables(ctx context.Context, schema string) ([]domain.TableMeta, error) {
	return nil, nil
}
func (fakeConn) Columns(ctx context.Context, schema, table string) ([]domain.ColumnMeta, error) {
	return nil, nil
}
func (fakeConn) AllForeignKeys(ctx context.Context) ([]domain.FK, error) {
	return nil, nil
}

func (fakeConn) ForeignKeys(ctx context.Context, schema, table string) ([]domain.FK, error) {
	return nil, nil
}

// fakeDriver dials successfully or fails on demand. A non-empty
// requiredPassword makes the dial password-sensitive; a non-nil conn is
// returned instead of the default so tests can observe its lifecycle.
type fakeDriver struct {
	name             string
	failDial         bool
	requiredPassword string
	conn             relviadriver.Conn
}

func (driver fakeDriver) Name() string { return driver.name }

func (driver fakeDriver) Connect(ctx context.Context, config domain.ConnConfig) (relviadriver.Conn, error) {
	if driver.failDial {
		return nil, domain.NewError(domain.ErrCodeDriverDial, nil, "boom")
	}
	if driver.requiredPassword != "" && config.Password != driver.requiredPassword {
		return nil, domain.NewError(domain.ErrCodeDriverDial, nil, "wrong password")
	}
	if driver.conn != nil {
		return driver.conn, nil
	}
	return fakeConn{}, nil
}

func newTestService(t *testing.T) *Service {
	t.Helper()
	dataDir := t.TempDir()
	storeInstance, err := store.Open(context.Background(), filepath.Join(dataDir, "relvia.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { storeInstance.Close() })
	secrets, err := secret.OpenMasterPassword(filepath.Join(dataDir, "secrets.bin"), "test-passphrase")
	if err != nil {
		t.Fatalf("open secrets: %v", err)
	}
	manager := relviadriver.NewManager(nil)
	t.Cleanup(manager.Close)
	return New(storeInstance, secrets, manager)
}

func validConfig() domain.ConnConfig {
	return domain.ConnConfig{
		Name:     "Local",
		Driver:   "fake",
		Host:     "127.0.0.1",
		Port:     3306,
		User:     "root",
		Database: "shop",
		Password: "s3cret",
	}
}

func TestSaveListDeleteRoundtrip(t *testing.T) {
	relviadriver.Register(fakeDriver{name: "fake"})
	service := newTestService(t)
	ctx := context.Background()

	saved, err := service.Save(ctx, validConfig())
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if saved.ID == "" || saved.Password != "" {
		t.Fatalf("save must assign id and strip password: %+v", saved)
	}

	list, err := service.List(ctx)
	if err != nil || len(list) != 1 || list[0].Password != "" {
		t.Fatalf("list: %v, %+v", err, list)
	}

	// The credential was stored in the secret store keyed by the
	// assigned ID.
	secrets := service.secrets
	if password, err := secrets.Get(saved.ID); err != nil || password != "s3cret" {
		t.Fatalf("credential not stored: %q, %v", password, err)
	}

	// Empty password on update keeps the existing credential.
	update := validConfig()
	update.ID = saved.ID
	update.Password = ""
	if _, err := service.Save(ctx, update); err != nil {
		t.Fatalf("update: %v", err)
	}
	if password, err := secrets.Get(saved.ID); err != nil || password != "s3cret" {
		t.Fatalf("credential lost on update: %q, %v", password, err)
	}

	// Delete removes both the config and the credential.
	if _, err := service.Delete(ctx, domain.ConnectionRef{ID: saved.ID}); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if list, _ := service.List(ctx); len(list) != 0 {
		t.Fatalf("connection not deleted")
	}
	if _, err := secrets.Get(saved.ID); !errors.Is(err, secret.ErrNotFound) {
		t.Fatalf("credential not deleted: %v", err)
	}

	// Deleting a missing connection reports conn.not_found.
	_, err = service.Delete(ctx, domain.ConnectionRef{ID: saved.ID})
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeConnNotFound {
		t.Fatalf("expected conn.not_found, got %v", err)
	}
}

func TestSaveValidation(t *testing.T) {
	service := newTestService(t)
	config := validConfig()
	config.Host = ""
	_, err := service.Save(context.Background(), config)
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeConnInvalid || coded.Params["field"] != "host" {
		t.Fatalf("expected conn.invalid{field:host}, got %v", err)
	}
}

// flakySecret simulates transient keyring failures on demand.
type flakySecret struct {
	secret.Store
	failSet    bool
	failGet    bool
	failDelete bool
}

func (flaky *flakySecret) Get(key string) (string, error) {
	if flaky.failGet {
		return "", errors.New("keyring down")
	}
	return flaky.Store.Get(key)
}

func (flaky *flakySecret) Set(key, value string) error {
	if flaky.failSet {
		return errors.New("keyring down")
	}
	return flaky.Store.Set(key, value)
}

func (flaky *flakySecret) Delete(key string) error {
	if flaky.failDelete {
		return errors.New("keyring down")
	}
	return flaky.Store.Delete(key)
}

// Row-first save: a credential failure leaves the row in place, so a
// retry converges instead of orphaning anything.
func TestSaveCredentialFailureIsRetryable(t *testing.T) {
	base := newTestService(t)
	flaky := &flakySecret{Store: base.secrets, failSet: true}
	service := New(base.store, flaky, base.manager)
	ctx := context.Background()

	if _, err := service.Save(ctx, validConfig()); err == nil {
		t.Fatal("save must fail when the credential store fails")
	}
	list, _ := service.List(ctx)
	if len(list) != 1 {
		t.Fatalf("config row must survive a credential failure, got %d rows", len(list))
	}

	flaky.failSet = false
	saved, err := service.Save(ctx, validConfigWithID(list[0].ID))
	if err != nil {
		t.Fatalf("retry save: %v", err)
	}
	if password, err := base.secrets.Get(saved.ID); err != nil || password != "s3cret" {
		t.Fatalf("credential missing after retry: %q, %v", password, err)
	}
}

// Credential-first delete: a credential failure keeps the row, so a
// retry can always finish the cleanup.
func TestDeleteCredentialFailureIsRetryable(t *testing.T) {
	base := newTestService(t)
	flaky := &flakySecret{Store: base.secrets, failDelete: true}
	service := New(base.store, flaky, base.manager)
	ctx := context.Background()

	saved, err := base.Save(ctx, validConfig())
	if err != nil {
		t.Fatalf("seed: %v", err)
	}
	if _, err := service.Delete(ctx, domain.ConnectionRef{ID: saved.ID}); err == nil {
		t.Fatal("delete must fail when the credential store fails")
	}
	if list, _ := service.List(ctx); len(list) != 1 {
		t.Fatal("row must survive a credential failure")
	}

	flaky.failDelete = false
	if _, err := service.Delete(ctx, domain.ConnectionRef{ID: saved.ID}); err != nil {
		t.Fatalf("retry delete: %v", err)
	}
	if list, _ := service.List(ctx); len(list) != 0 {
		t.Fatal("row not deleted after retry")
	}
	if _, err := base.secrets.Get(saved.ID); !errors.Is(err, secret.ErrNotFound) {
		t.Fatalf("credential not deleted after retry: %v", err)
	}
}

// closeRecordingConn reports Close through a channel — Delete tears the
// pool down in the background.
type closeRecordingConn struct {
	fakeConn
	closed chan struct{}
}

func (conn *closeRecordingConn) Close() error {
	close(conn.closed)
	return nil
}

// Deleting a connection closes its pooled connection along with the row.
func TestDeleteClosesPooledConnection(t *testing.T) {
	conn := &closeRecordingConn{closed: make(chan struct{})}
	relviadriver.Register(fakeDriver{name: "fake-pooled", conn: conn})
	service := newTestService(t)
	ctx := context.Background()

	pooled := validConfig()
	pooled.Driver = "fake-pooled"
	saved, err := service.Save(ctx, pooled)
	if err != nil {
		t.Fatalf("seed: %v", err)
	}

	config, err := LoadConfig(ctx, service.store, service.secrets, saved.ID)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if _, err := service.manager.Get(ctx, config); err != nil {
		t.Fatalf("pool: %v", err)
	}

	if _, err := service.Delete(ctx, domain.ConnectionRef{ID: saved.ID}); err != nil {
		t.Fatalf("delete: %v", err)
	}
	select {
	case <-conn.closed:
	case <-time.After(2 * time.Second):
		t.Fatal("delete must close the pooled connection")
	}
}

// Closing a connection drops its pooled connection while keeping the
// saved config intact; repeated closes are no-ops and empty IDs reject.
func TestCloseDropsPooledConnectionAndIsIdempotent(t *testing.T) {
	conn := &closeRecordingConn{closed: make(chan struct{})}
	relviadriver.Register(fakeDriver{name: "fake-close", conn: conn})
	service := newTestService(t)
	ctx := context.Background()

	pooled := validConfig()
	pooled.Driver = "fake-close"
	saved, err := service.Save(ctx, pooled)
	if err != nil {
		t.Fatalf("seed: %v", err)
	}
	config, err := LoadConfig(ctx, service.store, service.secrets, saved.ID)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if _, err := service.manager.Get(ctx, config); err != nil {
		t.Fatalf("pool: %v", err)
	}

	if _, err := service.Close(ctx, domain.ConnectionRef{ID: saved.ID}); err != nil {
		t.Fatalf("close: %v", err)
	}
	select {
	case <-conn.closed:
	case <-time.After(2 * time.Second):
		t.Fatal("close must drop the pooled connection")
	}
	if list, _ := service.List(ctx); len(list) != 1 {
		t.Fatal("close must keep the saved connection config")
	}
	// Closing again when no pool is live is a no-op.
	if _, err := service.Close(ctx, domain.ConnectionRef{ID: saved.ID}); err != nil {
		t.Fatalf("idempotent close: %v", err)
	}

	_, err = service.Close(ctx, domain.ConnectionRef{})
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeConnInvalid || coded.Params["field"] != "id" {
		t.Fatalf("expected conn.invalid{field:id}, got %v", err)
	}
}

// Updating an existing connection evicts any active pool built from the
// prior parameters immediately.
func TestSaveUpdateDropsPooledConnection(t *testing.T) {
	conn := &closeRecordingConn{closed: make(chan struct{})}
	relviadriver.Register(fakeDriver{name: "fake-save-evict", conn: conn})
	service := newTestService(t)
	ctx := context.Background()

	pooled := validConfig()
	pooled.Driver = "fake-save-evict"
	saved, err := service.Save(ctx, pooled)
	if err != nil {
		t.Fatalf("seed: %v", err)
	}
	config, err := LoadConfig(ctx, service.store, service.secrets, saved.ID)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if _, err := service.manager.Get(ctx, config); err != nil {
		t.Fatalf("pool: %v", err)
	}

	edit := pooled
	edit.ID = saved.ID
	edit.Host = "127.0.0.2"
	if _, err := service.Save(ctx, edit); err != nil {
		t.Fatalf("update: %v", err)
	}
	select {
	case <-conn.closed:
	case <-time.After(2 * time.Second):
		t.Fatal("save update must evict the prior pooled connection")
	}
}

func validConfigWithID(id string) domain.ConnConfig {
	config := validConfig()
	config.ID = id
	return config
}

func TestConnectivity(t *testing.T) {
	relviadriver.Register(fakeDriver{name: "fake"})
	relviadriver.Register(fakeDriver{name: "fake-fail", failDial: true})
	service := newTestService(t)
	ctx := context.Background()

	saved, err := service.Save(ctx, validConfig())
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	result, err := service.Test(ctx, domain.ConnectionRef{ID: saved.ID})
	if err != nil || !result.OK {
		t.Fatalf("test: %+v, %v", result, err)
	}

	failing := validConfig()
	failing.Driver = "fake-fail"
	failingID, err := service.Save(ctx, failing)
	if err != nil {
		t.Fatalf("save failing: %v", err)
	}
	_, err = service.Test(ctx, domain.ConnectionRef{ID: failingID.ID})
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeDriverDial {
		t.Fatalf("expected driver.dial_failed, got %v", err)
	}

	// Unknown driver name reports driver.unknown.
	unknown := validConfig()
	unknown.Driver = "nope"
	savedUnknown, _ := service.Save(ctx, unknown)
	_, err = service.Test(ctx, domain.ConnectionRef{ID: savedUnknown.ID})
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeDriverUnknown {
		t.Fatalf("expected driver.unknown, got %v", err)
	}
}

func (fakeConn) Query(ctx context.Context, spec domain.QuerySpec) (domain.Result, error) {
	return domain.Result{}, nil
}

// An unsaved config dials as given: the form's password reaches the
// driver without any store roundtrip.
func TestTestConfigDialsUnsavedConfig(t *testing.T) {
	relviadriver.Register(fakeDriver{name: "fake-password", requiredPassword: "s3cret"})
	service := newTestService(t)

	config := validConfig()
	config.Driver = "fake-password"
	config.Password = "s3cret"
	result, err := service.TestConfig(context.Background(), config)
	if err != nil || !result.OK {
		t.Fatalf("test unsaved config: %+v, %v", result, err)
	}

	config.Password = "wrong"
	_, err = service.TestConfig(context.Background(), config)
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeDriverDial {
		t.Fatalf("wrong password must fail the dial, got %v", err)
	}
}

// An existing ID with no stored credential dials passwordless — the
// not-found read is a tolerated shape, not an error.
func TestTestConfigDialsPasswordlessWhenNoCredentialStored(t *testing.T) {
	relviadriver.Register(fakeDriver{name: "fake-open"})
	service := newTestService(t)
	ctx := context.Background()

	passwordless := validConfig()
	passwordless.Password = ""
	saved, err := service.Save(ctx, passwordless)
	if err != nil {
		t.Fatalf("seed: %v", err)
	}
	if _, err := service.secrets.Get(saved.ID); !errors.Is(err, secret.ErrNotFound) {
		t.Fatalf("seed must store no credential: %v", err)
	}

	edit := validConfigWithID(saved.ID)
	edit.Password = ""
	if _, err := service.TestConfig(ctx, edit); err != nil {
		t.Fatalf("a credential-less id must dial passwordless, got %v", err)
	}
}

// A failing secret store aborts the dial with the coded conn.credential
// error — an unavailable credential is not a passwordless dial.
func TestTestConfigReportsCredentialStoreFailure(t *testing.T) {
	relviadriver.Register(fakeDriver{name: "fake-open"})
	base := newTestService(t)
	flaky := &flakySecret{Store: base.secrets, failGet: true}
	service := New(base.store, flaky, base.manager)
	ctx := context.Background()

	saved, err := base.Save(ctx, validConfig())
	if err != nil {
		t.Fatalf("seed: %v", err)
	}

	edit := validConfigWithID(saved.ID)
	edit.Password = ""
	_, err = service.TestConfig(ctx, edit)
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeConnCredential {
		t.Fatalf("expected conn.credential_unavailable, got %v", err)
	}
}

// An empty password on an existing ID falls back to the stored
// credential, mirroring the save contract.
func TestTestConfigFallsBackToStoredCredential(t *testing.T) {
	relviadriver.Register(fakeDriver{name: "fake-password", requiredPassword: "s3cret"})
	service := newTestService(t)
	ctx := context.Background()

	saved, err := service.Save(ctx, validConfig())
	if err != nil {
		t.Fatalf("seed: %v", err)
	}

	edit := validConfigWithID(saved.ID)
	edit.Driver = "fake-password"
	edit.Password = ""
	result, err := service.TestConfig(ctx, edit)
	if err != nil || !result.OK {
		t.Fatalf("stored credential must back an empty form password: %+v, %v", result, err)
	}
}

func (conn fakeConn) PlanStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft) (domain.StructurePlan, error) {
	return domain.StructurePlan{}, nil
}

func (conn fakeConn) ReadStructureSnapshot(ctx context.Context, schema, table string) (domain.StructureSnapshot, error) {
	return domain.StructureSnapshot{}, nil
}

func (conn fakeConn) ApplyStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft, confirmHash string) (domain.StructureApplyResult, error) {
	return domain.StructureApplyResult{}, nil
}
