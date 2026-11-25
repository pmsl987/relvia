package query

import (
	"context"
	"testing"
	"time"

	"github.com/ykan821/kingfisher/internal/service/cancel"
)

// TestLeaseExpiryJudgment pins the reaper's judgment: a renewed query
// expires past the TTL, a fresh renewal does not, and an untracked id
// never expires.
func TestLeaseExpiryJudgment(t *testing.T) {
	tracked := newLeases()
	anchor := time.Now()
	tracked.renew([]string{"q1"})

	if tracked.expired("q1", anchor.Add(leaseTTL-time.Second)) {
		t.Fatal("a fresh renewal must not expire within the TTL")
	}
	if !tracked.expired("q1", anchor.Add(leaseTTL+time.Second)) {
		t.Fatal("a renewal must expire past the TTL")
	}
	if tracked.expired("q-untracked", anchor.Add(leaseTTL+time.Hour)) {
		t.Fatal("an untracked id must never expire")
	}

	tracked.drop("q1")
	if tracked.expired("q1", anchor.Add(leaseTTL+time.Hour)) {
		t.Fatal("a dropped id must never expire")
	}
}

// TestReapOnceSkipsUntracked pins the reaper's reach: an expired
// tracked query gets cancelled, an in-flight query with no lease record
// stays untouched.
func TestReapOnceSkipsUntracked(t *testing.T) {
	table := newLeases()
	cancels := cancel.New()

	expiredCtx, expiredCancel := context.WithCancel(context.Background())
	defer expiredCancel()
	untrackedCtx, untrackedCancel := context.WithCancel(context.Background())
	defer untrackedCancel()
	if !cancels.Register("expired", expiredCancel) || !cancels.Register("untracked", untrackedCancel) {
		t.Fatal("register in-flight calls")
	}
	t.Cleanup(func() {
		cancels.Unregister("expired")
		cancels.Unregister("untracked")
	})

	// "expired" holds a stale lease record; "untracked" is in flight
	// with no record at all.
	table.last["expired"] = time.Now().Add(-2 * leaseTTL)

	reapOnce(table, cancels)

	select {
	case <-expiredCtx.Done():
	default:
		t.Fatal("an expired tracked query must be cancelled by the reaper")
	}
	select {
	case <-untrackedCtx.Done():
		t.Fatal("an in-flight query with no lease record must stay untouched")
	default:
	}
}

// TestReapOnceDropsOrphanRecords pins the sweep bound: a record whose
// call is no longer in flight (a renewal racing a finished call) is
// dropped by the next reap pass.
func TestReapOnceDropsOrphanRecords(t *testing.T) {
	table := newLeases()
	cancels := cancel.New()

	_, cancel := context.WithCancel(context.Background())
	defer cancel()
	if !cancels.Register("in-flight", cancel) {
		t.Fatal("register in-flight call")
	}
	t.Cleanup(func() { cancels.Unregister("in-flight") })

	// "orphan" holds a fresh record but no call in flight.
	table.last["orphan"] = time.Now()
	table.last["in-flight"] = time.Now()

	reapOnce(table, cancels)

	table.mutex.Lock()
	_, orphanKept := table.last["orphan"]
	_, flightKept := table.last["in-flight"]
	table.mutex.Unlock()
	if orphanKept {
		t.Fatal("an orphaned record must be dropped by the reap pass")
	}
	if !flightKept {
		t.Fatal("an in-flight query's record must survive the reap pass")
	}
}
