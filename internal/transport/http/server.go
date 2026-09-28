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
	dispatcher *Dispatcher
	server     *http.Server
}

// New creates the HTTP server for the given application.
func New(a *app.App, addr string) *Server {
	server := &Server{dispatcher: NewAppDispatcher(a)}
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

	data, err := server.dispatcher.Handle(r.Context(), req.Method, req.Params)
	if err != nil {
		writeJSON(w, http.StatusOK, rpcResponse{Error: toRPCError(req.Method, err)})
		return
	}
	writeJSON(w, http.StatusOK, rpcResponse{OK: true, Data: data})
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
