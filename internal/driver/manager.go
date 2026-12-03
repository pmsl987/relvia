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

// Tracker reports the connection IDs storage still knows about. Pooled
// IDs it omits are orphans — their config row is gone. An error means
// "unknown", never "nothing is tracked".
type Tracker func(ctx context.Context) (map[string]struct{}, error)

// Manager pools connections by connection ID: repeated metadata and
// query calls reuse one live connection instead of re-dialing. A config
// change invalidates the pool; the reaper closes idle pools and — when
// a tracker is set — pools whose ID no longer exists in storage.
type Manager struct {
	mutex      sync.Mutex
	entries    map[string]*managedEntry
	tracker    Tracker
	stopReaper chan struct{}
	stopOnce   sync.Once
}

// NewManager starts the reaper. The optional tracker turns the reaper
// into an orphan sweeper; without it only idle pools are reaped.
func NewManager(tracker ...Tracker) *Manager {
	manager := &Manager{entries: map[string]*managedEntry{}, stopReaper: make(chan struct{})}
	if len(tracker) > 0 {
		manager.tracker = tracker[0]
	}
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

// Remove drops the pooled connection for id and closes it in the
// background — sql.DB.Close waits for in-flight queries, and the caller
// (connection deletion) must not block on a long-running one. A missing
// id is a no-op; the reaper backstops if the close never completes.
func (manager *Manager) Remove(id string) {
	manager.mutex.Lock()
	entry, ok := manager.entries[id]
	delete(manager.entries, id)
	manager.mutex.Unlock()
	if !ok {
		return
	}
	go func() { _ = entry.conn.Close() }() // cleanup path: the delete result is what matters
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
			manager.reapUntracked()
		}
	}
}

func (manager *Manager) reapIdle() {
	manager.evict(func(_ string, entry *managedEntry) bool {
		return time.Since(entry.lastUsed) <= idleTimeout
	})
}

// reapUntracked closes pools whose ID the tracker no longer reports —
// the backstop for removals the Delete path did not reach (races,
// future callers). A tracker failure skips the sweep entirely.
func (manager *Manager) reapUntracked() {
	if manager.tracker == nil {
		return
	}
	tracked, err := manager.tracker(context.Background())
	if err != nil {
		return
	}
	manager.evict(func(id string, _ *managedEntry) bool {
		_, ok := tracked[id]
		return ok
	})
}

// evict removes entries the keep predicate rejects and closes them
// outside the lock: database/sql Close waits for in-flight queries — a
// slow one would otherwise block every Get for its whole duration. The
// entry is already gone; waiters dial fresh.
func (manager *Manager) evict(keep func(id string, entry *managedEntry) bool) {
	manager.mutex.Lock()
	expired := make([]Conn, 0)
	for id, entry := range manager.entries {
		if !keep(id, entry) {
			expired = append(expired, entry.conn)
			delete(manager.entries, id)
		}
	}
	manager.mutex.Unlock()
	for _, conn := range expired {
		_ = conn.Close() // cleanup path: reaping is best-effort
	}
}
