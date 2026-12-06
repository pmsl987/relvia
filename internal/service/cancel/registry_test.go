package cancel

import (
	"context"
	"testing"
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
