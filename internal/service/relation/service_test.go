package relation

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
	kingfisherdriver "github.com/ykan821/kingfisher/internal/driver"
	"github.com/ykan821/kingfisher/internal/secret"
	"github.com/ykan821/kingfisher/internal/service/connector"
	"github.com/ykan821/kingfisher/internal/store"
)

// fakeRelationConn satisfies driver.Conn with canned column metadata.
type fakeRelationConn struct{}

func (fakeRelationConn) Ping(ctx context.Context) error { return nil }
func (fakeRelationConn) Close() error                   { return nil }
func (fakeRelationConn) Schemas(ctx context.Context) ([]domain.Schema, error) {
	return nil, nil
}
func (fakeRelationConn) Tables(ctx context.Context, schema string) ([]domain.TableMeta, error) {
	return nil, nil
}
func (fakeRelationConn) Columns(ctx context.Context, schema, table string) ([]domain.ColumnMeta, error) {
	if table == "users" {
		return []domain.ColumnMeta{{Name: "id", IsPrimary: true}, {Name: "name"}}, nil
	}
	if table == "orders" {
		return []domain.ColumnMeta{{Name: "order_id", IsPrimary: true}, {Name: "user_id"}}, nil
	}
	return []domain.ColumnMeta{}, nil
}
func (fakeRelationConn) ForeignKeys(ctx context.Context, schema, table string) ([]domain.FK, error) {
	return nil, nil
}
func (fakeRelationConn) Query(ctx context.Context, spec domain.QuerySpec) (domain.Result, error) {
	return domain.Result{}, nil
}

type fakeRelationDriver struct{}

func (fakeRelationDriver) Name() string { return "fake-rel" }
func (fakeRelationDriver) Connect(ctx context.Context, cfg domain.ConnConfig) (kingfisherdriver.Conn, error) {
	return fakeRelationConn{}, nil
}

func newTestService(t *testing.T) *Service {
	t.Helper()
	kingfisherdriver.Register(fakeRelationDriver{})

	dataDir := t.TempDir()
	storeInstance, err := store.Open(context.Background(), filepath.Join(dataDir, "kingfisher.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { storeInstance.Close() })

	manager := kingfisherdriver.NewManager()
	t.Cleanup(manager.Close)
	secrets, err := secret.OpenMasterPassword(filepath.Join(dataDir, "secrets.bin"), "test-passphrase")
	if err != nil {
		t.Fatalf("open secrets: %v", err)
	}
	resolver := connector.New(manager, storeInstance, secrets)
	return New(storeInstance, resolver)
}

func seedConnection(t *testing.T, service *Service) string {
	t.Helper()
	// Store a connection directly (the relation service only reads it).
	ctx := context.Background()
	config := domain.ConnConfig{
		ID: "conn-rel", Name: "Test", Driver: "fake-rel",
		Host: "h", Port: 1, User: "u", Database: "shop",
	}
	if err := service.store.SaveConnection(ctx, config); err != nil {
		t.Fatalf("seed connection: %v", err)
	}
	return config.ID
}

func validRelation(connectionID string) domain.Relation {
	return domain.Relation{
		ID: "rel-1", ConnectionID: connectionID,
		FromSchema: "shop", FromTable: "orders", FromColumn: "user_id",
		ToSchema: "shop", ToTable: "users", ToColumn: "id",
		Type: domain.RelationTypeOneToMany, Name: "下单用户",
	}
}

func TestSaveListDelete(t *testing.T) {
	service := newTestService(t)
	connectionID := seedConnection(t, service)
	ctx := context.Background()

	saved, err := service.Save(ctx, validRelation(connectionID))
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if saved.ID != "rel-1" {
		t.Fatalf("id: %+v", saved)
	}

	list, err := service.List(ctx, domain.RelationListRequest{ConnectionID: connectionID})
	if err != nil || len(list) != 1 || list[0].Name != "下单用户" {
		t.Fatalf("list: %v, %+v", err, list)
	}

	if _, err := service.Delete(ctx, domain.RelationDeleteRequest{ID: "rel-1"}); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if list, _ := service.List(ctx, domain.RelationListRequest{ConnectionID: connectionID}); len(list) != 0 {
		t.Fatalf("not deleted")
	}
}

func TestSaveRejectsCrossSchema(t *testing.T) {
	service := newTestService(t)
	connectionID := seedConnection(t, service)

	relation := validRelation(connectionID)
	relation.ToSchema = "analytics"

	_, err := service.Save(context.Background(), relation)
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeRelationCrossSchema {
		t.Fatalf("expected relation.cross_schema, got %v", err)
	}
}

func TestSaveRejectsMissingEndpoint(t *testing.T) {
	service := newTestService(t)
	connectionID := seedConnection(t, service)

	relation := validRelation(connectionID)
	relation.FromColumn = "nonexistent_column"

	_, err := service.Save(context.Background(), relation)
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeRelationEndpoint {
		t.Fatalf("expected relation.endpoint_missing, got %v", err)
	}
}

func TestSaveRejectsInvalidType(t *testing.T) {
	service := newTestService(t)
	connectionID := seedConnection(t, service)

	relation := validRelation(connectionID)
	relation.Type = "M:N"

	_, err := service.Save(context.Background(), relation)
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeRelationInvalid {
		t.Fatalf("expected relation.invalid, got %v", err)
	}
}

func TestSaveRejectsDuplicatePair(t *testing.T) {
	service := newTestService(t)
	connectionID := seedConnection(t, service)
	ctx := context.Background()

	if _, err := service.Save(ctx, validRelation(connectionID)); err != nil {
		t.Fatalf("seed save: %v", err)
	}

	// Same pair, reversed endpoints: still a duplicate.
	reversed := validRelation(connectionID)
	reversed.ID = "rel-2"
	reversed.FromSchema, reversed.ToSchema = "shop", "shop"
	reversed.FromTable, reversed.FromColumn = "users", "id"
	reversed.ToTable, reversed.ToColumn = "orders", "user_id"

	_, err := service.Save(ctx, reversed)
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeRelationDuplicate {
		t.Fatalf("expected relation.duplicate, got %v", err)
	}

	// Updating the original (same ID, new type) keeps its own row.
	updated := validRelation(connectionID)
	updated.Type = domain.RelationTypeOneToOne
	if _, err := service.Save(ctx, updated); err != nil {
		t.Fatalf("update existing: %v", err)
	}
}
