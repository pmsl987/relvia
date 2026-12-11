// Package http adapts services to an HTTP server: a JSON-RPC endpoint,
// an SSE event stream, and embedded frontend assets.
package http

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/ykan821/kingfisher/internal/app"
	"github.com/ykan821/kingfisher/internal/domain"
	"github.com/ykan821/kingfisher/internal/exportdownloads"
)

// Server wires the assembled services to HTTP.
type Server struct {
	dispatcher *Dispatcher
	server     *http.Server
}

// New creates the HTTP server for the given application.
func New(a *app.App, addr string) *Server {
	server := &Server{dispatcher: NewAppDispatcher(a)}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /rpc", server.handleRPC)
	mux.HandleFunc("GET /export/download", server.handleExportDownload)
	mux.Handle("/", spaHandler())
	server.server = &http.Server{Addr: addr, Handler: mux}
	return server
}

// Run starts the server and blocks until ctx is cancelled or the server fails.
func (server *Server) Run(ctx context.Context) error {
	// Keepalive is explicit: a half-open client (an OS-level death
	// without a clean TCP close) dies by the probe and frees the
	// connection; the lease model relies on connections that die on
	// their own.
	listenConfig := net.ListenConfig{KeepAlive: 15 * time.Second}
	listener, err := listenConfig.Listen(ctx, "tcp", server.server.Addr)
	if err != nil {
		return fmt.Errorf("http: listen: %w", err)
	}
	errCh := make(chan error, 1)
	go func() {
		if err := server.server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()
	slog.Info("kingfisher server listening", "addr", listener.Addr().String())

	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return server.server.Shutdown(shutdownCtx)
	case err := <-errCh:
		return err
	}
}

type rpcRequest struct {
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

type rpcResponse struct {
	OK    bool      `json:"ok"`
	Data  any       `json:"data,omitempty"`
	Error *rpcError `json:"error,omitempty"`
}

type rpcError struct {
	Code   string         `json:"code"`
	Detail string         `json:"detail,omitempty"`
	Params map[string]any `json:"params,omitempty"`
}

// maxRequestBody bounds a single RPC request to keep malformed clients
// from draining memory.
const maxRequestBody = 1 << 20 // 1 MiB

func (server *Server) handleRPC(w http.ResponseWriter, r *http.Request) {
	// The endpoint carries no authentication, so web pages must not be
	// able to reach it: a cross-origin POST fires its side effects even
	// though same-origin policy hides the response. The JSON content
	// type forces the CORS preflight this server never grants, and a
	// Host naming this machine directly turns away DNS-rebound domains.
	if !isLocalHost(r.Host) {
		writeJSON(w, http.StatusForbidden, rpcResponse{Error: &rpcError{Code: "rpc.forbidden"}})
		return
	}
	if mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mediaType != "application/json" {
		writeJSON(w, http.StatusUnsupportedMediaType, rpcResponse{Error: &rpcError{Code: "rpc.unsupported_media_type"}})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBody)
	var req rpcRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, rpcResponse{Error: &rpcError{Code: "rpc.bad_request"}})
		return
	}

	// The call outlives the request: a browser disconnect (a closed
	// tab, a dev-server hot reload) never aborts a run mid-flight.
	// Stopping is query.cancel's job; a read query whose client is
	// truly gone stops renewing its lease and the reaper cancels it
	// (spec §5). WithoutCancel drops the cancellation, keeps the
	// request's values.
	data, err := server.dispatcher.Handle(context.WithoutCancel(r.Context()), req.Method, req.Params)
	if err != nil {
		writeJSON(w, http.StatusOK, rpcResponse{Error: toRPCError(req.Method, err)})
		return
	}
	writeJSON(w, http.StatusOK, rpcResponse{OK: true, Data: data})
}

// isLocalHost reports whether the Host header names this machine
// directly: localhost or an IP literal, with or without port. A
// DNS-rebound request keeps the attacker's domain in the Host, which
// is exactly what gets rejected; IP literals survive because binding
// a LAN address on purpose is an operator decision.
func isLocalHost(hostport string) bool {
	name := hostport
	if withoutPort, _, err := net.SplitHostPort(hostport); err == nil {
		name = withoutPort
	}
	return net.ParseIP(name) != nil || strings.EqualFold(name, "localhost")
}

// handleExportDownload serves one finished browser export as an
// attachment, consuming its one-shot token; the file dies with the
// download. Same host guard as the RPC endpoint — the server carries
// no authentication, so only a host naming this machine directly may
// pull files.
func (server *Server) handleExportDownload(w http.ResponseWriter, r *http.Request) {
	if !isLocalHost(r.Host) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	path, filename, ok := exportdownloads.Take(r.URL.Query().Get("token"))
	if !ok {
		http.Error(w, "unknown or consumed download token", http.StatusNotFound)
		return
	}
	// ServeFile hides its failures behind the response it has already
	// begun, so the file is proven readable before anything is written.
	// An unreadable file is logged and left in place — the export must
	// not die silently with its consumed token; whatever remains on
	// disk stays recoverable by hand until the next startup sweep.
	file, err := os.Open(path)
	if err != nil {
		slog.Warn("export download file unreadable", "path", path, "filename", filename, "err", err)
		http.Error(w, "export file is no longer readable", http.StatusInternalServerError)
		return
	}
	_ = file.Close()
	disposition := mime.FormatMediaType("attachment", map[string]string{"filename": filename})
	if disposition == "" {
		disposition = "attachment"
	}
	w.Header().Set("Content-Disposition", disposition)
	http.ServeFile(w, r, path)
	if err := os.Remove(path); err != nil {
		slog.Warn("export download file cleanup failed", "path", path, "err", err)
	}
}

// toRPCError maps service errors to the wire contract.
func toRPCError(method string, err error) *rpcError {
	return rpcErrorFrom(SanitizeError(method, err))
}

// SanitizeError maps service errors to the wire contract: coded errors
// pass through, anything else becomes rpc.internal with the detail kept
// in logs only. Shared with the IPC bridge.
func SanitizeError(method string, err error) *domain.Error {
	var coded *domain.Error
	if errors.As(err, &coded) {
		return coded
	}
	slog.Error("rpc internal error", "method", method, "err", err)
	return domain.NewError(domain.ErrCodeRpcInternal,
		map[string]any{"method": method}, "")
}

func rpcErrorFrom(coded *domain.Error) *rpcError {
	return &rpcError{Code: coded.Code, Detail: coded.Detail, Params: coded.Params}
}

func writeJSON(w http.ResponseWriter, status int, body rpcResponse) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body) // cleanup path: headers are already sent
}
