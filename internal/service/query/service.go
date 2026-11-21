// Package query executes structured, bounded queries and manages
// in-flight cancellation.
package query

import (
	"context"
	"encoding/json"
	"errors"
	"sync"

	"github.com/ykan821/kingfisher/internal/domain"
	"github.com/ykan821/kingfisher/internal/service/connector"
)

// Service runs queries through pooled driver connections.
type Service struct {
	resolver *connector.Resolver

	mutex    sync.Mutex
	inFlight map[string]context.CancelFunc

	// Committed apply batches by id (idempotency replay): bounded FIFO,
	// one entry per committed batch. The replay window only needs to
	// outlive a client's retry of the same batch — a bound of a few
	// dozen recent batches covers any realistic retry. applyInFlight
	// holds the batches currently executing: a same-id retry arriving
	// before the first commits must wait, not execute — the
	// commit-succeeded-but-response-lost window includes "still
	// running".
	applyMutex    sync.Mutex
	applyBatches  map[string]domain.ApplyResult
	applyOrder    []string
	applyInFlight map[string]chan struct{}
}

// applyBatchLimit bounds the idempotency replay window.
const applyBatchLimit = 128

// New builds the query service.
func New(resolver *connector.Resolver) *Service {
	return &Service{
		resolver:      resolver,
		inFlight:      map[string]context.CancelFunc{},
		applyBatches:  map[string]domain.ApplyResult{},
		applyInFlight: map[string]chan struct{}{},
	}
}

// ExecRequest is the wire form of one query execution: the spec plus
// client bookkeeping fields (spec-api: query_id enables cancellation).
type ExecRequest struct {
	domain.QuerySpec
}

// SqlRequest is the wire form of one free-form statement execution
// (the SQL editor channel): a single read-only statement with the same
// query_id cancellation contract as Exec. Schema becomes the session's
// current database for the statement (unqualified table names resolve
// there).
type SqlRequest struct {
	ConnID  string `json:"conn_id"`
	Schema  string `json:"schema,omitempty"`
	Sql     string `json:"sql"`
	RowCap  int    `json:"row_cap,omitempty"`
	QueryID string `json:"query_id,omitempty"`
}

// cancellable runs fn under a cancellable context when a query_id is
// supplied, registering it for query.cancel. Whatever triggered the
// cancellation — the client's own cancel, a shutdown, a lost parent —
// the failed call answers with the coded query.cancelled contract
// error (spec-api §5), not an internal one.
func (service *Service) cancellable(ctx context.Context, queryID string, fn func(ctx context.Context) error) error {
	if queryID == "" {
		return cancellationError(fn(ctx))
	}
	execCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	service.register(queryID, cancel)
	defer service.unregister(queryID)
	return cancellationError(fn(execCtx))
}

// cancellationError maps an execution error onto the wire contract: a
// cancelled context becomes query.cancelled, anything else (including
// a coded domain error) passes through untouched.
func cancellationError(err error) error {
	if errors.Is(err, context.Canceled) {
		return domain.NewError(domain.ErrCodeQueryCancelled, nil, "")
	}
	return err
}

// Exec runs one structured query. Cancellation: requests carrying a
// query_id can be aborted with query.cancel before they complete.
func (service *Service) Exec(ctx context.Context, request ExecRequest) (domain.Result, error) {
	spec := request.QuerySpec
	conn, err := service.resolver.Connect(ctx, spec.ConnID)
	if err != nil {
		return domain.Result{}, err
	}

	var result domain.Result
	err = service.cancellable(ctx, spec.QueryID, func(execCtx context.Context) error {
		var execErr error
		result, execErr = conn.Query(execCtx, spec)
		return execErr
	})
	return result, err
}

// ExecSql runs one free-form read-only statement.
func (service *Service) ExecSql(ctx context.Context, request SqlRequest) (domain.Result, error) {
	conn, err := service.resolver.Connect(ctx, request.ConnID)
	if err != nil {
		return domain.Result{}, err
	}

	var result domain.Result
	err = service.cancellable(ctx, request.QueryID, func(execCtx context.Context) error {
		var execErr error
		result, execErr = conn.ExecSql(execCtx, request.Sql, request.Schema, request.RowCap)
		return execErr
	})
	return result, err
}

// ApplyChangesRequest is the wire form of one edit-buffer submission:
// the change set against the connection's table; query_id makes the
// transaction cancellable (spec-api: query.cancel).
type ApplyChangesRequest struct {
	ConnID  string `json:"conn_id"`
	QueryID string `json:"query_id,omitempty"`
	domain.ChangeSet
}

// ApplyChanges commits buffered grid edits as one transaction.
// Idempotency: a change set carrying a batch_id replays the stored
// result of an already-committed batch instead of executing again —
// the commit-succeeded-but-response-lost window would otherwise
// double-apply INSERTs on retry. A same-id request arriving while the
// first is still executing waits for it and replays its outcome; a
// rolled-back first attempt frees the id, and the retry executes.
// Cancellation: a request carrying a query_id can be aborted with
// query.cancel — the open transaction rolls back whole.
func (service *Service) ApplyChanges(ctx context.Context, request ApplyChangesRequest) (domain.ApplyResult, error) {
	if request.BatchID == "" {
		return service.applyOnce(ctx, request)
	}
	for {
		service.applyMutex.Lock()
		if result, replayed := service.applyBatches[request.BatchID]; replayed {
			service.applyMutex.Unlock()
			return result, nil
		}
		if done, running := service.applyInFlight[request.BatchID]; running {
			service.applyMutex.Unlock()
			select {
			case <-done:
				// Committed → replay above; failed → the slot is free
				// again and this request executes.
				continue
			case <-ctx.Done():
				return domain.ApplyResult{}, cancellationError(ctx.Err())
			}
		}
		done := make(chan struct{})
		service.applyInFlight[request.BatchID] = done
		service.applyMutex.Unlock()

		result, err := service.applyOnce(ctx, request)

		service.applyMutex.Lock()
		// Only committed batches enter the replay window: a failed
		// batch rolled back server-side, so retrying the same id must
		// execute again. The in-flight slot leaves before the done
		// channel closes, so a woken waiter cannot re-observe it.
		if err == nil {
			if _, exists := service.applyBatches[request.BatchID]; !exists {
				service.applyBatches[request.BatchID] = result
				service.applyOrder = append(service.applyOrder, request.BatchID)
				if len(service.applyOrder) > applyBatchLimit {
					delete(service.applyBatches, service.applyOrder[0])
					service.applyOrder = service.applyOrder[1:]
				}
			}
		}
		delete(service.applyInFlight, request.BatchID)
		service.applyMutex.Unlock()
		close(done)
		return result, err
	}
}

// applyOnce runs one change set through a connection as one
// cancellable transaction.
func (service *Service) applyOnce(ctx context.Context, request ApplyChangesRequest) (domain.ApplyResult, error) {
	conn, err := service.resolver.Connect(ctx, request.ConnID)
	if err != nil {
		return domain.ApplyResult{}, err
	}
	var result domain.ApplyResult
	err = service.cancellable(ctx, request.QueryID, func(execCtx context.Context) error {
		var applyErr error
		result, applyErr = conn.ApplyChanges(execCtx, request.ChangeSet)
		return applyErr
	})
	return result, err
}

// ExportRequest is the wire form of one file export: the query spec
// (the tab's filter and order) plus the target format, path, and
// encoding options. The path comes from the client's save dialog; the
// server does no UI.
type ExportRequest struct {
	domain.QuerySpec
	Format  string               `json:"format"`
	Path    string               `json:"path"`
	Options domain.ExportOptions `json:"options,omitempty"`
}

// UnmarshalJSON overrides the embedded QuerySpec's decoder, which
// would otherwise swallow the request itself and drop Format/Path.
func (request *ExportRequest) UnmarshalJSON(data []byte) error {
	if err := request.QuerySpec.UnmarshalJSON(data); err != nil {
		return err
	}
	var tail struct {
		Format  string               `json:"format"`
		Path    string               `json:"path"`
		Options domain.ExportOptions `json:"options"`
	}
	if err := json.Unmarshal(data, &tail); err != nil {
		return err
	}
	request.Format = tail.Format
	request.Path = tail.Path
	request.Options = tail.Options
	return nil
}

// Export streams every row matching the spec into a local file.
// Cancellation matches Exec: a request carrying a query_id can be
// aborted with query.cancel — the loop stops and the partial file is
// removed.
func (service *Service) Export(ctx context.Context, request ExportRequest) (domain.ExportResult, error) {
	spec := request.QuerySpec
	conn, err := service.resolver.Connect(ctx, spec.ConnID)
	if err != nil {
		return domain.ExportResult{}, err
	}
	var result domain.ExportResult
	err = service.cancellable(ctx, spec.QueryID, func(execCtx context.Context) error {
		var exportErr error
		result, exportErr = conn.Export(execCtx, spec, request.Format, request.Path, request.Options)
		return exportErr
	})
	return result, err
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
