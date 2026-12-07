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
type fakeRelationConn struct{ kingfisherdriver.Conn }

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
func (fakeRelationConn) AllForeignKeys(ctx context.Context) ([]domain.FK, error) {
	return []domain.FK{
		// Duplicates the seeded manual pair (shop.orders.user_id -> shop.users.id).
		{Name: "fk_orders_user", Schema: "shop", Table: "orders", Column: "user_id",
			RefSchema: "shop", RefTable: "users", RefColumn: "id"},
		// Independent edge.
		{Name: "fk_lines_order", Schema: "shop", Table: "order_lines", Column: "order_id",
			RefSchema: "shop", RefTable: "orders", RefColumn: "order_id"},
	}, nil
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

// fakeDownConn mimics an unreachable host: the pool is lazy, so the
// dial error surfaces on the first metadata call, not at Connect.
type fakeDownConn struct{ kingfisherdriver.Conn }

func (fakeDownConn) Ping(ctx context.Context) error { return errors.New("dial tcp: i/o timeout") }
func (fakeDownConn) Close() error                   { return nil }
func (fakeDownConn) AllForeignKeys(ctx context.Context) ([]domain.FK, error) {
	return nil, errors.New("dial tcp: i/o timeout")
}

type fakeDownDriver struct{}

func (fakeDownDriver) Name() string { return "fake-down" }
func (fakeDownDriver) Connect(ctx context.Context, cfg domain.ConnConfig) (kingfisherdriver.Conn, error) {
	return fakeDownConn{}, nil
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

func seedConnection(t *testing.T, service *Service, id string) string {
	t.Helper()
	return seedConnectionDriver(t, service, id, "fake-rel")
}

func seedConnectionDriver(t *testing.T, service *Service, id, driver string) string {
	t.Helper()
	// Store a connection directly (the relation service only reads it).
	ctx := context.Background()
	config := domain.ConnConfig{
		ID: id, Name: "Test " + id, Driver: driver,
		Host: "h", Port: 1, User: "u", Database: "shop",
	}
	if err := service.store.SaveConnection(ctx, config); err != nil {
		t.Fatalf("seed connection: %v", err)
	}
	return config.ID
}

func validRelation(fromConnectionID, toConnectionID string) domain.Relation {
	return domain.Relation{
		ID: "rel-1", FromConnectionID: fromConnectionID, ToConnectionID: toConnectionID,
		FromSchema: "shop", FromTable: "orders", FromColumn: "user_id", FromCard: "N",
		ToSchema: "shop", ToTable: "users", ToColumn: "id", ToCard: "1",
		Name: "下单用户",
	}
}

func TestSaveListDelete(t *testing.T) {
	service := newTestService(t)
	connectionID := seedConnection(t, service, "conn-rel")
	ctx := context.Background()

	saved, err := service.Save(ctx, validRelation(connectionID, connectionID))
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if saved.ID != "rel-1" {
		t.Fatalf("id: %+v", saved)
	}

	list, err := service.List(ctx, domain.RelationListRequest{})
	if err != nil || len(list) != 1 || list[0].Name != "下单用户" {
		t.Fatalf("list: %v, %+v", err, list)
	}

	if _, err := service.Delete(ctx, domain.RelationDeleteRequest{ID: "rel-1"}); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if list, _ := service.List(ctx, domain.RelationListRequest{}); len(list) != 0 {
		t.Fatalf("not deleted")
	}
}

func TestSaveAllowsCrossSchemaAndInstance(t *testing.T) {
	service := newTestService(t)
	connA := seedConnection(t, service, "conn-a")
	connB := seedConnection(t, service, "conn-b")

	// Cross schema AND cross instance: from shop.orders (A) to crm.users (B).
	relation := validRelation(connA, connB)
	relation.ToSchema = "crm"

	if _, err := service.Save(context.Background(), relation); err != nil {
		t.Fatalf("cross-schema/instance save should pass: %v", err)
	}
}

func TestSaveRejectsMissingEndpoint(t *testing.T) {
	service := newTestService(t)
	connectionID := seedConnection(t, service, "conn-rel")

	relation := validRelation(connectionID, connectionID)
	relation.FromColumn = "nonexistent_column"

	_, err := service.Save(context.Background(), relation)
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeRelationEndpoint {
		t.Fatalf("expected relation.endpoint_missing, got %v", err)
	}
}

func TestSaveRejectsInvalidCard(t *testing.T) {
	service := newTestService(t)
	connectionID := seedConnection(t, service, "conn-rel")

	relation := validRelation(connectionID, connectionID)
	relation.FromCard = "M"

	_, err := service.Save(context.Background(), relation)
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeRelationInvalid {
		t.Fatalf("expected relation.invalid, got %v", err)
	}
}

func TestSaveDerivesTypeFromCards(t *testing.T) {
	service := newTestService(t)
	connectionID := seedConnection(t, service, "conn-rel")

	// Both "1" cards must derive "1:1" regardless of the client's type.
	relation := validRelation(connectionID, connectionID)
	relation.FromCard, relation.ToCard = "1", "1"
	relation.Type = domain.RelationTypeManyToMany

	saved, err := service.Save(context.Background(), relation)
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if saved.Type != domain.RelationTypeOneToOne {
		t.Fatalf("type should be derived as 1:1, got %s", saved.Type)
	}
}

func TestSaveRejectsDuplicatePair(t *testing.T) {
	service := newTestService(t)
	connectionID := seedConnection(t, service, "conn-rel")
	ctx := context.Background()

	if _, err := service.Save(ctx, validRelation(connectionID, connectionID)); err != nil {
		t.Fatalf("seed save: %v", err)
	}

	// Same pair, reversed endpoints: still a duplicate.
	reversed := validRelation(connectionID, connectionID)
	reversed.ID = "rel-2"
	reversed.FromSchema, reversed.FromTable, reversed.FromColumn = "shop", "users", "id"
	reversed.ToSchema, reversed.ToTable, reversed.ToColumn = "shop", "orders", "user_id"

	_, err := service.Save(ctx, reversed)
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeRelationDuplicate {
		t.Fatalf("expected relation.duplicate, got %v", err)
	}

	// Updating the original (same ID, flipped cardinality) keeps its own row.
	updated := validRelation(connectionID, connectionID)
	updated.FromCard = "1"
	if _, err := service.Save(ctx, updated); err != nil {
		t.Fatalf("update existing: %v", err)
	}
}

func TestLookupSkipsUnreachableConnections(t *testing.T) {
	service := newTestService(t)
	kingfisherdriver.Register(fakeDownDriver{})
	healthy := seedConnection(t, service, "conn-ok")
	seedConnectionDriver(t, service, "conn-down", "fake-down")
	ctx := context.Background()

	if _, err := service.Save(ctx, validRelation(healthy, healthy)); err != nil {
		t.Fatalf("seed save: %v", err)
	}

	edges, err := service.Lookup(ctx, domain.RelationLookupRequest{})
	if err != nil {
		t.Fatalf("lookup must survive an unreachable connection: %v", err)
	}
	for _, edge := range edges {
		if edge.FromConnectionID == "conn-down" || edge.ToConnectionID == "conn-down" {
			t.Fatalf("down connection contributed an edge: %+v", edge)
		}
	}
	// The manual edge plus the healthy connection's FK edge must both
	// survive (1 manual + 1 fk, mirroring the merged-lookup test).
	manualCount, fkCount := 0, 0
	for _, edge := range edges {
		switch edge.Source {
		case "manual":
			manualCount++
		case "fk":
			fkCount++
		}
	}
	if manualCount != 1 || fkCount != 1 {
		t.Fatalf("expected 1 manual + 1 fk edge despite the down connection, got %d/%d: %+v",
			manualCount, fkCount, edges)
	}
}

func TestLookupMergesManualAndForeignKeys(t *testing.T) {
	service := newTestService(t)
	connectionID := seedConnection(t, service, "conn-rel")
	ctx := context.Background()

	if _, err := service.Save(ctx, validRelation(connectionID, connectionID)); err != nil {
		t.Fatalf("seed save: %v", err)
	}

	edges, err := service.Lookup(ctx, domain.RelationLookupRequest{})
	if err != nil {
		t.Fatalf("lookup: %v", err)
	}
	manualCount, fkCount := 0, 0
	for _, edge := range edges {
		switch edge.Source {
		case "manual":
			manualCount++
		case "fk":
			// The FK duplicating the manual pair must be suppressed.
			if edge.FromTable == "orders" && edge.FromColumn == "user_id" {
				t.Fatalf("fk duplicating manual pair should be suppressed: %+v", edge)
			}
			if edge.FromTable != "order_lines" {
				t.Fatalf("unexpected fk edge: %+v", edge)
			}
			fkCount++
		}
	}
	if manualCount != 1 || fkCount != 1 {
		t.Fatalf("expected 1 manual + 1 fk edge, got %d/%d: %+v", manualCount, fkCount, edges)
	}
}

func (conn fakeRelationConn) PlanStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft) (domain.StructurePlan, error) {
	return domain.StructurePlan{}, nil
}

func (conn fakeRelationConn) ReadStructureSnapshot(ctx context.Context, schema, table string) (domain.StructureSnapshot, error) {
	return domain.StructureSnapshot{}, nil
}

func (conn fakeRelationConn) ApplyStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft, confirmHash string) (domain.StructureApplyResult, error) {
	return domain.StructureApplyResult{}, nil
}
