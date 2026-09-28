package wails

import (
	"context"
	"encoding/json"

	kingfisherhttp "github.com/ykan821/kingfisher/internal/transport/http"
)

// BridgeRequest is the single IPC envelope: the same {method, params}
// the HTTP endpoint accepts.
type BridgeRequest struct {
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

// Bridge exposes the shared dispatcher over IPC as one binding, so a
// service registered once is callable on both transports and the
// frontend keeps a single entry point instead of a per-method table.
type Bridge struct {
	dispatcher *kingfisherhttp.Dispatcher
}

// NewBridge builds the IPC bridge over the shared dispatcher.
func NewBridge(dispatcher *kingfisherhttp.Dispatcher) *Bridge {
	return &Bridge{dispatcher: dispatcher}
}

// Call routes one wire method through the dispatcher.
func (bridge *Bridge) Call(ctx context.Context, request BridgeRequest) (any, error) {
	result, err := bridge.dispatcher.Handle(ctx, request.Method, request.Params)
	if err != nil {
		return nil, kingfisherhttp.SanitizeError(request.Method, err)
	}
	return result, nil
}
