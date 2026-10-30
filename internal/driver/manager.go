package driver

import (
	"context"
	"reflect"
	"sync"
	"time"

	"github.com/ykan821/kingfisher/internal/domain"
)

// idleTimeout closes pooled connections that went unused for a while;
// recycleInterval is the reaper's tick.
const (
	idleTimeout     = 5 * time.Minute
	recycleInterval = 1 * time.Minute
)

// managedEntry is one pooled connection with its lifecycle bookkeeping.
type managedEntry struct {
	conn     Conn
	config   domain.ConnConfig // the config the pool was built from
	lastUsed time.Time
}

// Manager pools connections by connection ID: repeated metadata and
// query calls reuse one live connection instead of re-dialing. A config
// change invalidates the pool; idle pools are reaped.
type Manager struct {
	mutex      sync.Mutex
	entries    map[string]*managedEntry
	stopReaper chan struct{}
	stopOnce   sync.Once
}

// NewManager starts the idle reaper.
func NewManager() *Manager {
	manager := &Manager{entries: map[string]*managedEntry{}, stopReaper: make(chan struct{})}
	go manager.reapLoop()
	return manager
}

// Get returns a pooled connection for the config, dialing on first use
// or after a config change. The returned Conn is shared: callers must
// not close it.
func (manager *Manager) Get(ctx context.Context, config domain.ConnConfig) (Conn, error) {
	manager.mutex.Lock()
	var stale Conn // released after unlock — see the note in reapIdle
	defer func() {
		if stale != nil {
			_ = stale.Close() // cleanup path: replacement is what matters
		}
	}()
	defer manager.mutex.Unlock()

	if entry, ok := manager.entries[config.ID]; ok {
		if reflect.DeepEqual(entry.config, config) {
			entry.lastUsed = time.Now()
			return entry.conn, nil
		}
		// Config changed: drop the stale pool, dial fresh below.
		stale = entry.conn
		delete(manager.entries, config.ID)
	}

	drv, err := Lookup(config.Driver)
	if err != nil {
		return nil, err
	}
	conn, err := drv.Connect(ctx, config)
	if err != nil {
		return nil, err
	}
	manager.entries[config.ID] = &managedEntry{conn: conn, config: config, lastUsed: time.Now()}
	return conn, nil
}

// Close stops the reaper and releases every pooled connection.
func (manager *Manager) Close() {
	manager.stopOnce.Do(func() { close(manager.stopReaper) })
	manager.mutex.Lock()
	expired := make([]Conn, 0, len(manager.entries))
	for id, entry := range manager.entries {
		expired = append(expired, entry.conn)
		delete(manager.entries, id)
	}
	manager.mutex.Unlock()
	// Close outside the lock: database/sql Close waits for in-flight
	// queries — holding the mutex through that would block every Get.
	for _, conn := range expired {
		_ = conn.Close() // cleanup path at shutdown
	}
}

func (manager *Manager) reapLoop() {
	ticker := time.NewTicker(recycleInterval)
	defer ticker.Stop()
	for {
		select {
		case <-manager.stopReaper:
			return
		case <-ticker.C:
			manager.reapIdle()
		}
	}
}

func (manager *Manager) reapIdle() {
	manager.mutex.Lock()
	expired := make([]Conn, 0)
	for id, entry := range manager.entries {
		if time.Since(entry.lastUsed) > idleTimeout {
			expired = append(expired, entry.conn)
			delete(manager.entries, id)
		}
	}
	manager.mutex.Unlock()
	// Close outside the lock: database/sql Close waits for in-flight
	// queries — a slow one would otherwise block every Get for its
	// whole duration. The entry is already gone; waiters dial fresh.
	for _, conn := range expired {
		_ = conn.Close() // cleanup path: reaping is best-effort
	}
}
