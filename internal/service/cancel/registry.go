// Package cancel holds the shared in-flight call registry: services
// running user-cancellable calls register their context here, and the
// one wire verb (query.cancel) aborts whichever call owns the id —
// queries, exports, structure plans and applies alike.
package cancel

import (
	"context"
	"sync"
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

// Register makes id cancellable until the matching Unregister.
func (registry *Registry) Register(id string, cancel context.CancelFunc) {
	registry.mutex.Lock()
	defer registry.mutex.Unlock()
	registry.calls[id] = cancel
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
