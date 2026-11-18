// Package query executes structured, bounded queries and manages
// in-flight cancellation.
package query

import (
	"context"
	"encoding/json"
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
// supplied, registering it for query.cancel.
func (service *Service) cancellable(ctx context.Context, queryID string, fn func(ctx context.Context) error) error {
	if queryID == "" {
		return fn(ctx)
	}
	execCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	service.register(queryID, cancel)
	defer service.unregister(queryID)
	return fn(execCtx)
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
// Cancellation: a request carrying a query_id can be aborted with
// query.cancel — the open transaction rolls back whole.
func (service *Service) ApplyChanges(ctx context.Context, request ApplyChangesRequest) (domain.ApplyResult, error) {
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
