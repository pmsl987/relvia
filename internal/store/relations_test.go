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
		ID: "rel-1", FromConnectionID: "conn-a", ToConnectionID: "conn-b",
		FromSchema: "shop", FromTable: "orders", FromColumn: "user_id",
		ToSchema: "crm", ToTable: "users", ToColumn: "id",
		Type: domain.RelationTypeOneToMany,
	}
	if err := store.SaveRelation(ctx, relation); err != nil {
		t.Fatalf("save: %v", err)
	}

	list, err := store.ListRelations(ctx)
	if err != nil || len(list) != 1 || list[0].ToConnectionID != "conn-b" {
		t.Fatalf("list: %v, %+v", err, list)
	}

	// Upsert keeps one row.
	relation.Name = "updated"
	if err := store.SaveRelation(ctx, relation); err != nil {
		t.Fatalf("update: %v", err)
	}
	if list, _ := store.ListRelations(ctx); len(list) != 1 || list[0].Name != "updated" {
		t.Fatalf("upsert wrong: %+v", list)
	}

	if err := store.DeleteRelation(ctx, relation.ID); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if _, err := store.GetRelation(ctx, relation.ID); !isRelationNotFound(t, err) {
		t.Fatalf("expected relation.not_found, got %v", err)
	}
}

func TestDeleteConnectionCascade(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()

	for _, id := range []string{"conn-x", "conn-y"} {
		if err := store.SaveConnection(ctx, domain.ConnConfig{
			ID: id, Name: id, Driver: "mysql",
			Host: "h", Port: 1, User: "u", Database: "d",
		}); err != nil {
			t.Fatalf("seed %s: %v", id, err)
		}
	}
	seed := func(id, fromConn, toConn string) {
		t.Helper()
		if err := store.SaveRelation(ctx, domain.Relation{
			ID: id, FromConnectionID: fromConn, ToConnectionID: toConn,
			FromSchema: "s", FromTable: "t1", FromColumn: "c1",
			ToSchema: "s", ToTable: "t2", ToColumn: "c2",
			Type: domain.RelationTypeOneToMany,
		}); err != nil {
			t.Fatalf("seed %s: %v", id, err)
		}
	}
	// Touching conn-x on either side; one relation wholly on conn-y.
	seed("rel-a", "conn-x", "conn-x")
	seed("rel-b", "conn-x", "conn-y")
	seed("rel-c", "conn-y", "conn-x")
	seed("rel-other", "conn-y", "conn-y")
	if err := store.SaveLayout(ctx, "conn-x", "s", `{"t1":{"x":1}}`); err != nil {
		t.Fatalf("seed layout: %v", err)
	}

	if err := store.DeleteConnectionCascade(ctx, "conn-x"); err != nil {
		t.Fatalf("cascade: %v", err)
	}
	remaining, _ := store.ListRelations(ctx)
	if len(remaining) != 1 || remaining[0].ID != "rel-other" {
		t.Fatalf("only conn-y's internal relation should survive: %+v", remaining)
	}
	if layout, _ := store.GetLayout(ctx, "conn-x", "s"); layout != "{}" {
		t.Fatalf("conn-x layout not deleted: %s", layout)
	}
	var coded *domain.Error
	if _, err := store.GetConnection(ctx, "conn-x"); !errors.As(err, &coded) || coded.Code != domain.ErrCodeConnNotFound {
		t.Fatalf("conn-x not deleted: %v", err)
	}
}

func isRelationNotFound(t *testing.T, err error) bool {
	t.Helper()
	var coded *domain.Error
	return errors.As(err, &coded) && coded.Code == domain.ErrCodeRelationNotFound
}
