// Package cancel holds the shared in-flight call registry: services
// running user-cancellable calls register their context here, and the
// one wire verb (query.cancel) aborts whichever call owns the id —
// queries, exports, structure plans and applies alike.
package cancel

import (
	"context"
	"errors"
	"sync"

	"github.com/ykan821/relvia/internal/domain"
)

// Registry maps caller-supplied call ids to their cancel funcs. Safe
// for concurrent use; cancelling an unknown or finished id is a no-op.
type Registry struct {
	mutex sync.Mutex
	calls map[string]context.CancelFunc
}

// New builds an empty registry.
func New() *Registry {
	return &Registry{calls: map[string]context.CancelFunc{}}
}

// Register makes id cancellable until the matching Unregister. It
// reports false when id is already in flight — the caller refuses the
// call instead of silently taking over the slot.
func (registry *Registry) Register(id string, cancel context.CancelFunc) bool {
	registry.mutex.Lock()
	defer registry.mutex.Unlock()
	if _, occupied := registry.calls[id]; occupied {
		return false
	}
	registry.calls[id] = cancel
	return true
}

// Unregister forgets id (its call finished).
func (registry *Registry) Unregister(id string) {
	registry.mutex.Lock()
	defer registry.mutex.Unlock()
	delete(registry.calls, id)
}

// Cancel aborts id's call when one is in flight; a no-op otherwise.
func (registry *Registry) Cancel(id string) {
	registry.mutex.Lock()
	cancel := registry.calls[id]
	registry.mutex.Unlock()
	if cancel != nil {
		cancel()
	}
}

// ActiveSet snapshots the calls currently in flight as a set — what
// the reaper and the renewal filter both read.
func (registry *Registry) ActiveSet() map[string]struct{} {
	registry.mutex.Lock()
	defer registry.mutex.Unlock()
	set := make(map[string]struct{}, len(registry.calls))
	for id := range registry.calls {
		set[id] = struct{}{}
	}
	return set
}

// Has reports whether id currently has a call in flight.
func (registry *Registry) Has(id string) bool {
	registry.mutex.Lock()
	defer registry.mutex.Unlock()
	_, inFlight := registry.calls[id]
	return inFlight
}

// Call runs fn under a cancellable context when id is non-empty,
// registering it so query.cancel can abort the call; an empty id runs
// fn on ctx as-is. An id already in flight refuses with the wire's
// query_id conflict error — that call never starts, and the in-flight
// one keeps its own registration untouched. A cancelled or
// deadline-exceeded run answers with the coded query.cancelled
// contract error, not an internal one.
func (registry *Registry) Call(ctx context.Context, id string, fn func(ctx context.Context) error) error {
	if id == "" {
		return CancellationError(fn(ctx))
	}
	execCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	if !registry.Register(id, cancel) {
		return domain.NewError(domain.ErrCodeQueryIdConflict, map[string]interface{}{"query_id": id},
			"query_id already in flight: "+id)
	}
	defer registry.Unregister(id)
	return CancellationError(fn(execCtx))
}

// CancellationError maps an execution error onto the wire contract: a
// cancelled or deadline-exceeded context becomes query.cancelled,
// anything else (including a coded domain error) passes through
// untouched.
func CancellationError(err error) error {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return domain.NewError(domain.ErrCodeQueryCancelled, nil, "")
	}
	return err
}
