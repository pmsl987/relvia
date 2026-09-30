package store

import (
	"context"
	"errors"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

func TestRelationCRUD(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()

	relation := domain.Relation{
		ID:           "rel-1",
		ConnectionID: "conn-1",
		FromSchema:   "shop",
		FromTable:    "orders",
		FromColumn:   "user_id",
		ToSchema:     "shop",
		ToTable:      "users",
		ToColumn:     "id",
		Type:         domain.RelationTypeOneToMany,
		Name:         "下单用户",
	}
	if err := store.SaveRelation(ctx, relation); err != nil {
		t.Fatalf("save: %v", err)
	}

	loaded, err := store.GetRelation(ctx, relation.ID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if loaded.FromTable != relation.FromTable || loaded.Type != relation.Type || loaded.Name != relation.Name {
		t.Fatalf("roundtrip mismatch: %+v", loaded)
	}

	list, err := store.ListRelations(ctx, relation.ConnectionID)
	if err != nil || len(list) != 1 {
		t.Fatalf("list: %v, len=%d", err, len(list))
	}

	// Upsert keeps one row.
	relation.Name = "updated"
	if err := store.SaveRelation(ctx, relation); err != nil {
		t.Fatalf("update: %v", err)
	}
	if list, _ := store.ListRelations(ctx, relation.ConnectionID); len(list) != 1 || list[0].Name != "updated" {
		t.Fatalf("upsert wrong: %+v", list)
	}

	if err := store.DeleteRelation(ctx, relation.ID); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if _, err := store.GetRelation(ctx, relation.ID); !isRelationNotFound(t, err) {
		t.Fatalf("expected relation.not_found, got %v", err)
	}
}

func TestRelationCascadeDeleteByConnection(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()

	for _, id := range []string{"rel-a", "rel-b", "rel-c"} {
		if err := store.SaveRelation(ctx, domain.Relation{
			ID: id, ConnectionID: "conn-x",
			FromSchema: "s", FromTable: "t1", FromColumn: "c1",
			ToSchema: "s", ToTable: "t2", ToColumn: "c2",
			Type: domain.RelationTypeOneToMany,
		}); err != nil {
			t.Fatalf("seed %s: %v", id, err)
		}
	}
	// Different connection — must survive.
	if err := store.SaveRelation(ctx, domain.Relation{
		ID: "rel-other", ConnectionID: "conn-y",
		FromSchema: "s", FromTable: "t1", FromColumn: "c1",
		ToSchema: "s", ToTable: "t2", ToColumn: "c2",
		Type: domain.RelationTypeOneToMany,
	}); err != nil {
		t.Fatalf("seed other: %v", err)
	}

	if err := store.DeleteRelationsByConnection(ctx, "conn-x"); err != nil {
		t.Fatalf("cascade: %v", err)
	}
	if list, _ := store.ListRelations(ctx, "conn-x"); len(list) != 0 {
		t.Fatalf("conn-x relations not deleted")
	}
	if list, _ := store.ListRelations(ctx, "conn-y"); len(list) != 1 {
		t.Fatalf("conn-y relation should survive cascade")
	}
}

func isRelationNotFound(t *testing.T, err error) bool {
	t.Helper()
	var coded *domain.Error
	return errors.As(err, &coded) && coded.Code == domain.ErrCodeRelationNotFound
}
