package cancel

import (
	"context"
	"errors"
	"testing"

	"github.com/ykan821/relvia/internal/domain"
)

func TestRegisterRefusesDuplicate(t *testing.T) {
	registry := New()
	firstReached := false
	if !registry.Register("id", context.CancelFunc(func() { firstReached = true })) {
		t.Fatal("a fresh id must register")
	}
	if registry.Register("id", context.CancelFunc(func() {})) {
		t.Fatal("an in-flight id must refuse a second registration")
	}
	registry.Cancel("id") // the first call's cancel — its registration was not replaced
	if !firstReached {
		t.Fatal("cancel must reach the first registered call")
	}
	registry.Unregister("id")
	if !registry.Register("id", context.CancelFunc(func() {})) {
		t.Fatal("a finished id's slot must be reusable")
	}
}

// blockingCall parks until its test signals, holding the registration
// so the window the assertions race against stays open.
func blockingCall(ctx context.Context, release <-chan struct{}) error {
	<-release
	return ctx.Err()
}

func TestCallWithoutIdRunsOnTheCallerContext(t *testing.T) {
	// Two concurrent id-less calls must both run: a wrong Call that
	// registered the empty id would refuse the second with the conflict
	// error.
	registry := New()
	release := make(chan struct{})
	done := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() {
			done <- registry.Call(context.Background(), "", func(ctx context.Context) error {
				<-release
				return nil
			})
		}()
	}
	close(release)
	for i := 0; i < 2; i++ {
		if err := <-done; err != nil {
			t.Fatalf("an id-less call must run as-is, got %v", err)
		}
	}
}

func TestCallRegistersAndUnregisters(t *testing.T) {
	registry := New()
	release := make(chan struct{})
	started := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		done <- registry.Call(context.Background(), "q-1", func(ctx context.Context) error {
			close(started)
			return blockingCall(ctx, release)
		})
	}()
	<-started // the registration happened before fn ran
	if !registry.Has("q-1") {
		t.Fatal("a running call must be registered")
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatalf("a finished call must pass its error through, got %v", err)
	}
	if registry.Has("q-1") {
		t.Fatal("a finished call must leave the registry")
	}
}

func TestCallMapsCancellationOntoTheWireContract(t *testing.T) {
	registry := New()
	release := make(chan struct{})
	started := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		done <- registry.Call(context.Background(), "q-1", func(ctx context.Context) error {
			close(started)
			return blockingCall(ctx, release)
		})
	}()
	<-started // cancel only once the registration is in place
	registry.Cancel("q-1")
	close(release)
	err := <-done
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeQueryCancelled {
		t.Fatalf("a cancelled call must surface query.cancelled, got %v", err)
	}
}

func TestCallMapsDeadlineExceededOntoTheWireContract(t *testing.T) {
	registry := New()
	err := registry.Call(context.Background(), "q-1", func(ctx context.Context) error {
		return context.DeadlineExceeded
	})
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeQueryCancelled {
		t.Fatalf("a deadline must surface query.cancelled, got %v", err)
	}
}

func TestCallRefusesAnIdAlreadyInFlight(t *testing.T) {
	registry := New()
	release := make(chan struct{})
	started := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		done <- registry.Call(context.Background(), "q-1", func(ctx context.Context) error {
			close(started)
			return blockingCall(ctx, release)
		})
	}()
	<-started // the duplicate races a live registration, not a cold registry

	err := registry.Call(context.Background(), "q-1", func(ctx context.Context) error {
		t.Fatal("the refused call must never run")
		return nil
	})
	var coded *domain.Error
	if !errors.As(err, &coded) || coded.Code != domain.ErrCodeQueryIdConflict {
		t.Fatalf("a duplicate id must refuse with the conflict code, got %v", err)
	}

	registry.Cancel("q-1")
	close(release)
	firstErr := <-done
	if firstErr == nil {
		t.Fatal("the first call must have been cancellable")
	}
	var first *domain.Error
	if !errors.As(firstErr, &first) || first.Code != domain.ErrCodeQueryCancelled {
		t.Fatalf("the surviving call must stay on the wire contract, got %v", firstErr)
	}
}

func TestCallPassesPlainErrorsThrough(t *testing.T) {
	registry := New()
	plain := errors.New("driver exploded")
	err := registry.Call(context.Background(), "q-1", func(ctx context.Context) error {
		return plain
	})
	if !errors.Is(err, plain) {
		t.Fatalf("a non-context error must pass through untouched, got %v", err)
	}
}

func TestActiveSetSnapshotsTheCallsInFlight(t *testing.T) {
	registry := New()
	registry.Register("a", func() {})
	registry.Register("b", func() {})
	set := registry.ActiveSet()
	_, hasA := set["a"]
	_, hasB := set["b"]
	if len(set) != 2 || !hasA || !hasB {
		t.Fatalf("want both ids in the set, got %v", set)
	}
	registry.Unregister("a")
	if _, present := registry.ActiveSet()["a"]; present {
		t.Fatal("a finished id must leave the set")
	}
}
