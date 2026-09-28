// Package http adapts services to an HTTP server: a JSON-RPC endpoint,
// an SSE event stream, and embedded frontend assets.
package http

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"time"

	"github.com/ykan821/kingfisher/internal/app"
	"github.com/ykan821/kingfisher/internal/domain"
)

// Server wires the assembled services to HTTP.
type Server struct {
	methods map[string]methodHandler
	server  *http.Server
}

// New creates the HTTP server for the given application.
func New(a *app.App, addr string) *Server {
	server := &Server{methods: map[string]methodHandler{}}
	for prefix, service := range map[string]any{
		"system":     a.System,
		"connection": a.Connection,
	} {
		for name, handler := range serviceMethods(prefix, service) {
			server.methods[name] = handler
		}
	}

	mux := http.NewServeMux()
	mux.HandleFunc("POST /rpc", server.handleRPC)
	mux.Handle("/", spaHandler())
	server.server = &http.Server{Addr: addr, Handler: mux}
	return server
}

// Run starts the server and blocks until ctx is cancelled or the server fails.
func (server *Server) Run(ctx context.Context) error {
	listener, err := net.Listen("tcp", server.server.Addr)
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
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBody)
	var req rpcRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, rpcResponse{Error: &rpcError{Code: "rpc.bad_request"}})
		return
	}

	handler, ok := server.methods[req.Method]
	if !ok {
		writeJSON(w, http.StatusOK, rpcResponse{Error: &rpcError{
			Code:   "rpc.unknown_method",
			Params: map[string]any{"method": req.Method},
		}})
		return
	}

	data, err := handler(r.Context(), req.Params)
	if err != nil {
		writeJSON(w, http.StatusOK, rpcResponse{Error: toRPCError(req.Method, err)})
		return
	}
	writeJSON(w, http.StatusOK, rpcResponse{OK: true, Data: data})
}

// toRPCError maps service errors to the wire contract: coded errors pass
// through, anything else is sanitized to rpc.internal (detail stays in logs).
func toRPCError(method string, err error) *rpcError {
	var coded *domain.Error
	if errors.As(err, &coded) {
		return &rpcError{Code: coded.Code, Detail: coded.Detail, Params: coded.Params}
	}
	slog.Error("rpc internal error", "method", method, "err", err)
	return &rpcError{Code: domain.ErrCodeRpcInternal, Params: map[string]any{"method": method}}
}

func writeJSON(w http.ResponseWriter, status int, body rpcResponse) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body) // cleanup path: headers are already sent
}
