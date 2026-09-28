package connection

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

// fakeConn satisfies driver.Conn without touching the network.
type fakeConn struct{}

func (fakeConn) Ping(ctx context.Context) error { return nil }
func (fakeConn) Close() error                   { return nil }

// fakeDriver dials successfully or fails on demand.
type fakeDriver struct {
	name     string
	failDial bool
}

func (driver fakeDriver) Name() string { return driver.name }

func (driver fakeDriver) Connect(ctx context.Context, config domain.ConnConfig) (kingfisherdriver.Conn, error) {
	if driver.failDial {
		return nil, domain.NewError(domain.ErrCodeDriverDial, nil, "boom")
	}
	return fakeConn{}, nil
}

func newTestService(t *testing.T) *Service {
	t.Helper()
	dataDir := t.TempDir()
	storeInstance, err := store.Open(context.Background(), filepath.Join(dataDir, "kingfisher.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { storeInstance.Close() })
	secrets, err := secret.OpenMasterPassword(filepath.Join(dataDir, "secrets.bin"), "test-passphrase")
	if err != nil {
		t.Fatalf("open secrets: %v", err)
	}
	return New(storeInstance, secrets)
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
	kingfisherdriver.Register(fakeDriver{name: "fake"})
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

	// Credential landed in the secret store keyed by the assigned ID.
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

func TestConnectivity(t *testing.T) {
	kingfisherdriver.Register(fakeDriver{name: "fake"})
	kingfisherdriver.Register(fakeDriver{name: "fake-fail", failDial: true})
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
