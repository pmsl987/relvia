package wails

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/ykan821/kingfisher/internal/domain"
)

func TestMarshalErrorCoded(t *testing.T) {
	err := domain.NewError(domain.ErrCodeDriverQuery, map[string]any{"table": "users"}, "boom")
	b := marshalError(err)
	if b == nil {
		t.Fatal("expected marshaled bytes, got nil")
	}
	var got map[string]any
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatalf("invalid json: %v", err)
	}
	if got["code"] != domain.ErrCodeDriverQuery {
		t.Fatalf("unexpected code: %v", got["code"])
	}
}

func TestMarshalErrorWrapped(t *testing.T) {
	wrapped := fmtWrap(domain.NewError("conn.dial_failed", nil, ""))
	b := marshalError(wrapped)
	if b == nil {
		t.Fatal("wrapped coded error should still marshal")
	}
}

func TestMarshalErrorFallback(t *testing.T) {
	if b := marshalError(errors.New("plain")); b != nil {
		t.Fatalf("plain error should fall back to default handling, got %s", b)
	}
}

func fmtWrap(err error) error {
	return errors.Join(err)
}
