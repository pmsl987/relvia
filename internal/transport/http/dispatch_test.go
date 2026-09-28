package http

import (
	"context"
	"testing"
)

// The wire convention is lower snake_case: multi-word Go method names
// must register as foreign_keys, not foreignKeys (spec-api contract).
type dispatchProbeService struct{}

func (dispatchProbeService) ForeignKeys(ctx context.Context) (string, error) {
	return "ok", nil
}

func TestDispatcherRegistersSnakeCaseNames(t *testing.T) {
	dispatcher := NewDispatcher()
	dispatcher.Register("probe", dispatchProbeService{})

	if _, err := dispatcher.Handle(context.Background(), "probe.foreign_keys", nil); err != nil {
		t.Fatalf("snake_case wire name must resolve: %v", err)
	}
	if _, err := dispatcher.Handle(context.Background(), "probe.foreignKeys", nil); err == nil {
		t.Fatal("camelCase must not be a registered wire name")
	}
}
