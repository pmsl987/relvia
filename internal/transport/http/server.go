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
)

// Server wires the assembled services to HTTP.
type Server struct {
	app    *app.App
	server *http.Server
}

// New creates the HTTP server for the given application.
func New(a *app.App, addr string) *Server {
	s := &Server{app: a}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /rpc", s.handleRPC)
	mux.Handle("/", spaHandler())
	s.server = &http.Server{Addr: addr, Handler: mux}
	return s
}

// Run starts the server and blocks until ctx is cancelled or the server fails.
func (s *Server) Run(ctx context.Context) error {
	listener, err := net.Listen("tcp", s.server.Addr)
	if err != nil {
		return fmt.Errorf("http: listen: %w", err)
	}
	errCh := make(chan error, 1)
	go func() {
		if err := s.server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()
	slog.Info("kingfisher server listening", "addr", listener.Addr().String())

	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return s.server.Shutdown(shutdownCtx)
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

func (s *Server) handleRPC(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBody)
	var req rpcRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, rpcResponse{Error: &rpcError{Code: "rpc.bad_request"}})
		return
	}
	data, rerr := s.dispatch(r.Context(), req)
	if rerr != nil {
		writeJSON(w, http.StatusOK, rpcResponse{Error: rerr})
		return
	}
	writeJSON(w, http.StatusOK, rpcResponse{OK: true, Data: data})
}

// dispatch routes a method name to its service implementation.
// Scaffold-level table; replaced by the reflective registry in M0.2.
func (s *Server) dispatch(ctx context.Context, req rpcRequest) (interface{}, *rpcError) {
	switch req.Method {
	case "system.ping":
		data, err := s.app.System.Ping(ctx)
		if err != nil {
			return nil, &rpcError{Code: "system.error", Detail: err.Error()}
		}
		return data, nil
	default:
		return nil, &rpcError{
			Code:   "rpc.unknown_method",
			Params: map[string]interface{}{"method": req.Method},
		}
	}
}

func writeJSON(w http.ResponseWriter, status int, body rpcResponse) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
