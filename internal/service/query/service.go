// Package query executes structured, bounded queries and manages
// in-flight cancellation.
package query

import (
	"context"
	"sync"

	"github.com/ykan821/kingfisher/internal/domain"
	"github.com/ykan821/kingfisher/internal/service/connector"
)

// Service runs queries through pooled driver connections.
type Service struct {
	resolver *connector.Resolver

	mutex    sync.Mutex
	inFlight map[string]context.CancelFunc
}

// New builds the query service.
func New(resolver *connector.Resolver) *Service {
	return &Service{resolver: resolver, inFlight: map[string]context.CancelFunc{}}
}

// ExecRequest is the wire form of one query execution: the spec plus
// client bookkeeping fields (spec-api: query_id enables cancellation).
type ExecRequest struct {
	domain.QuerySpec
}

// Exec runs one structured query. Cancellation: requests carrying a
// query_id can be aborted with query.cancel before they complete.
func (service *Service) Exec(ctx context.Context, request ExecRequest) (domain.Result, error) {
	spec := request.QuerySpec
	conn, err := service.resolver.Connect(ctx, spec.ConnID)
	if err != nil {
		return domain.Result{}, err
	}

	if spec.QueryID != "" {
		execCtx, cancel := context.WithCancel(ctx)
		defer cancel()
		service.register(spec.QueryID, cancel)
		defer service.unregister(spec.QueryID)
		ctx = execCtx
	}

	result, err := conn.Query(ctx, spec)
	if err != nil {
		return domain.Result{}, err
	}
	return result, nil
}

// CancelRequest names an in-flight query.
type CancelRequest struct {
	QueryID string `json:"query_id"`
}

// Cancel aborts an in-flight query. Cancelling an unknown or finished
// query succeeds as a no-op.
func (service *Service) Cancel(ctx context.Context, request CancelRequest) (struct{}, error) {
	service.mutex.Lock()
	cancel, ok := service.inFlight[request.QueryID]
	service.mutex.Unlock()
	if ok {
		cancel()
	}
	return struct{}{}, nil
}

func (service *Service) register(queryID string, cancel context.CancelFunc) {
	service.mutex.Lock()
	defer service.mutex.Unlock()
	service.inFlight[queryID] = cancel
}

func (service *Service) unregister(queryID string) {
	service.mutex.Lock()
	defer service.mutex.Unlock()
	delete(service.inFlight, queryID)
}
