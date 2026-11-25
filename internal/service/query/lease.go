package query

import (
	"sync"
	"time"

	"github.com/ykan821/kingfisher/internal/service/cancel"
)

// leaseTTL is the presence window one renewal buys: a read query whose
// owner has not renewed within the window is an orphan, and the reaper
// cancels it.
const leaseTTL = 30 * time.Second

// reapInterval is the reaper's scan period; reclaim latency is at most
// leaseTTL + reapInterval.
const reapInterval = 5 * time.Second

// leases holds the per-query renewal timestamps of read-channel
// queries. A query with no record is never reclaimable: channels that
// do not renew (write paths, callers without renewal support) stay out
// of the reaper's reach.
type leases struct {
	mutex sync.Mutex
	last  map[string]time.Time
}

func newLeases() *leases {
	return &leases{last: map[string]time.Time{}}
}

// renew advances the presence proof of the named queries.
func (l *leases) renew(ids []string) {
	if len(ids) == 0 {
		return
	}
	now := time.Now()
	l.mutex.Lock()
	defer l.mutex.Unlock()
	for _, id := range ids {
		l.last[id] = now
	}
}

// expired reports whether id holds a lease past the TTL. No record
// reads as not expired.
func (l *leases) expired(id string, now time.Time) bool {
	l.mutex.Lock()
	defer l.mutex.Unlock()
	renewed, tracked := l.last[id]
	return tracked && now.Sub(renewed) > leaseTTL
}

// drop forgets id (its call finished).
func (l *leases) drop(id string) {
	l.mutex.Lock()
	defer l.mutex.Unlock()
	delete(l.last, id)
}

// retainActive drops records whose call is no longer in flight — a
// renewal racing a finished call can leave an orphaned record behind;
// the reaper sweep bounds any orphan's lifetime to one reap interval.
func (l *leases) retainActive(active map[string]struct{}) {
	l.mutex.Lock()
	defer l.mutex.Unlock()
	for id := range l.last {
		if _, ok := active[id]; !ok {
			delete(l.last, id)
		}
	}
}

// reapOnce cancels every in-flight query whose lease expired and drops
// the records of calls no longer in flight.
func reapOnce(l *leases, cancels *cancel.Registry) {
	now := time.Now()
	inFlight := cancels.Active()
	active := make(map[string]struct{}, len(inFlight))
	for _, id := range inFlight {
		active[id] = struct{}{}
		if l.expired(id, now) {
			cancels.Cancel(id)
		}
	}
	l.retainActive(active)
}
