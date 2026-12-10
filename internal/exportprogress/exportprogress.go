// Package exportprogress holds the rows-written counters of in-flight
// exports: the driver loop adds as it writes, and query.export_progress
// reads. The counters live in their own package because the driver and
// the query service share no import path — driver.Conn.Export's
// signature carries no progress callback.
package exportprogress

import (
	"sync"
	"sync/atomic"
)

var (
	mutex    sync.RWMutex
	counters = map[string]*atomic.Int64{}
)

// Create starts id's counter at zero.
func Create(id string) {
	mutex.Lock()
	defer mutex.Unlock()
	counters[id] = &atomic.Int64{}
}

// Delete forgets id's counter: the export call has returned, so later
// reads are the no-op zero.
func Delete(id string) {
	mutex.Lock()
	defer mutex.Unlock()
	delete(counters, id)
}

// Counter returns id's live counter, or nil when unknown — the writer
// loop resolves once and then increments without touching the map.
func Counter(id string) *atomic.Int64 {
	mutex.RLock()
	defer mutex.RUnlock()
	return counters[id]
}

// Get reports the rows id has written so far; an unknown id reads as
// zero.
func Get(id string) int64 {
	mutex.RLock()
	counter := counters[id]
	mutex.RUnlock()
	if counter == nil {
		return 0
	}
	return counter.Load()
}
