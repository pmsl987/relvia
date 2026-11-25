package wails

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	kingfisherhttp "github.com/ykan821/kingfisher/internal/transport/http"
)

// CloseRequestEvent asks the frontend to confirm closing the window
// (it answers with the same dialog dirty tabs get).
const CloseRequestEvent = "app:close-requested"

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
	window     *application.WebviewWindow
	allowClose atomic.Bool
}

// NewBridge builds the IPC bridge over the shared dispatcher.
func NewBridge(dispatcher *kingfisherhttp.Dispatcher) *Bridge {
	return &Bridge{dispatcher: dispatcher}
}

// BindWindow attaches the guarded window (call once after creation).
func (bridge *Bridge) BindWindow(window *application.WebviewWindow) {
	bridge.window = window
}

// WindowClosingHook keeps the window up until the frontend answers:
// the native close emits CloseRequestEvent, and AllowClose (the
// confirmed path) closes for real. Hooks run before the built-in
// destroy listener, so Cancel leaves the window alive.
func (bridge *Bridge) WindowClosingHook(event *application.WindowEvent) {
	if bridge.allowClose.Load() || bridge.window == nil {
		return
	}
	bridge.window.EmitEvent(CloseRequestEvent, nil)
	event.Cancel()
}

// AllowClose is the IPC binding called after the user confirms:
// pass the hook on the next close.
func (bridge *Bridge) AllowClose() {
	bridge.allowClose.Store(true)
	if bridge.window != nil {
		bridge.window.Close()
	}
}

// Call routes one wire method through the dispatcher. The call
// outlives the request, matching the HTTP transport: a closing window
// must not abort a run mid-flight — the lease reaper is the reclaim
// path (spec-api §5).
func (bridge *Bridge) Call(ctx context.Context, request BridgeRequest) (any, error) {
	started := time.Now()
	result, err := bridge.dispatcher.Handle(context.WithoutCancel(ctx), request.Method, request.Params)
	if err != nil {
		slog.Warn("ipc call failed", "method", request.Method, "elapsed", time.Since(started), "err", err)
		return nil, kingfisherhttp.SanitizeError(request.Method, err)
	}
	slog.Debug("ipc call", "method", request.Method, "elapsed", time.Since(started))
	return result, nil
}
