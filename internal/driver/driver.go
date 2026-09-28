// Package driver defines the database driver abstraction: dialects are
// isolated behind these interfaces and registered by name.
package driver

import (
	"context"
	"sync"

	"github.com/ykan821/kingfisher/internal/domain"
)

// Driver connects to a database described by a ConnConfig.
type Driver interface {
	Name() string
	Connect(ctx context.Context, config domain.ConnConfig) (Conn, error)
}

// Conn is a live connection to a database. Metadata and query methods
// join in later milestones; dial and liveness come first.
type Conn interface {
	Ping(ctx context.Context) error
	Close() error
}

var (
	registryMutex sync.RWMutex
	registry      = map[string]Driver{}
)

// Register makes a driver available under its name. Intended for package
// init functions.
func Register(d Driver) {
	registryMutex.Lock()
	defer registryMutex.Unlock()
	registry[d.Name()] = d
}

// Lookup returns the driver registered under name.
func Lookup(name string) (Driver, error) {
	registryMutex.RLock()
	defer registryMutex.RUnlock()
	d, ok := registry[name]
	if !ok {
		return nil, domain.NewError(domain.ErrCodeDriverUnknown,
			map[string]any{"driver": name}, "")
	}
	return d, nil
}
