package http

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

// The wire convention is lower snake_case: multi-word Go method names
// must register as foreign_keys, not foreignKeys (spec-api contract).
type dispatchProbeService struct{}

func (dispatchProbeService) ForeignKeys(ctx context.Context) (string, error) {
	return "ok", nil
}

// Wrong handler shapes (pointer request, extra argument) — the typo
// class the startup warning exists to name.
func (dispatchProbeService) PointerRequest(ctx context.Context, request *string) (string, error) {
	return "ok", nil
}

func (dispatchProbeService) ExtraArgument(ctx context.Context, request string, extra int) (string, error) {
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

func TestDispatcherWarnsOnShapeMismatch(t *testing.T) {
	var log bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&log, nil)))
	defer slog.SetDefault(previous)

	dispatcher := NewDispatcher()
	dispatcher.Register("probe", dispatchProbeService{})

	for _, method := range []string{"probe.pointer_request", "probe.extra_argument"} {
		if _, err := dispatcher.Handle(context.Background(), method, nil); err == nil {
			t.Fatalf("%s must stay off the wire", method)
		}
	}
	logged := log.String()
	for _, name := range []string{"PointerRequest", "ExtraArgument"} {
		if !strings.Contains(logged, name) {
			t.Fatalf("startup log must name the skipped %s, got: %s", name, logged)
		}
	}
	if strings.Contains(log.String(), "foreign_keys") {
		t.Fatalf("a well-shaped method must not warn, got: %s", log.String())
	}
}

// A handler panic must surface as rpc.internal for that one call — the
// process (and every other wire method) keeps serving.
type panicProbeService struct{}

func (panicProbeService) Boom(ctx context.Context) (string, error) {
	panic("boom")
}

func TestDispatcherRecoversHandlerPanics(t *testing.T) {
	dispatcher := NewDispatcher()
	dispatcher.Register("probe", panicProbeService{})

	_, err := dispatcher.Handle(context.Background(), "probe.boom", nil)
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeRpcInternal {
		t.Fatalf("a handler panic must surface as rpc.internal, got %v", err)
	}
	// The dispatcher keeps working after the recovery.
	if _, err := dispatcher.Handle(context.Background(), "probe.boom", nil); err == nil {
		t.Fatal("the dispatcher must keep serving after a recovered panic")
	}
}
