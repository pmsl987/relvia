// Package query executes structured, bounded queries and manages
// in-flight cancellation.
package query

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/ykan821/kingfisher/internal/domain"
	"github.com/ykan821/kingfisher/internal/exportdownloads"
	"github.com/ykan821/kingfisher/internal/exportprogress"
	"github.com/ykan821/kingfisher/internal/service/cancel"
	"github.com/ykan821/kingfisher/internal/service/connector"
)

// Service runs queries through pooled driver connections.
type Service struct {
	resolver *connector.Resolver
	cancels  *cancel.Registry
	leases   *leases

	// exportSlots is the export concurrency gate (R8): each running
	// export holds one database connection and one file stream for the
	// run's whole life, and the gate keeps that multiplication bounded.
	exportSlots chan struct{}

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

// The export resource gates (spec-api §8): at most four runs at once,
// each capped at thirty minutes — over either line the run aborts
// through the same cancellation path a Stop takes.
const (
	exportConcurrencyLimit = 4
	exportDurationLimit    = 30 * time.Minute
)

// New builds the query service over the shared cancel registry and
// starts the lease reaper.
func New(resolver *connector.Resolver, cancels *cancel.Registry) *Service {
	service := &Service{
		resolver:      resolver,
		cancels:       cancels,
		leases:        newLeases(),
		exportSlots:   make(chan struct{}, exportConcurrencyLimit),
		applyBatches:  map[string]domain.ApplyResult{},
		applyInFlight: map[string]chan struct{}{},
	}
	go service.reapLoop()
	return service
}

// reapLoop cancels orphaned read queries periodically; it lives with
// the process.
func (service *Service) reapLoop() {
	ticker := time.NewTicker(reapInterval)
	defer ticker.Stop()
	for range ticker.C {
		reapOnce(service.leases, service.cancels)
	}
}

// ExecRequest is the wire form of one query execution: the spec plus
// client bookkeeping fields (spec-api: query_id enables cancellation).
type ExecRequest struct {
	domain.QuerySpec
}

// SqlRequest is the wire form of one free-form statement execution
// (the SQL editor channel): a single statement whose authority is the
// session's own privileges, with the same query_id cancellation
// contract as Exec. Schema becomes the session's current database for
// the statement (unqualified table names resolve there).
type SqlRequest struct {
	ConnID  string `json:"conn_id"`
	Schema  string `json:"schema,omitempty"`
	Sql     string `json:"sql"`
	RowCap  int    `json:"row_cap,omitempty"`
	QueryID string `json:"query_id,omitempty"`
}

// cancellable runs fn under a cancellable context when a query_id is
// supplied, registering it for query.cancel. Read channels (leaseable)
// also hold a lease: their query_id renews while the client stays
// present, and the reaper cancels the query when renewals stop. The
// failed call answers with the coded query.cancelled contract error
// (spec-api §5), not an internal one.
func (service *Service) cancellable(ctx context.Context, queryID string, leaseable bool, fn func(ctx context.Context) error) error {
	if queryID == "" {
		return cancellationError(fn(ctx))
	}
	execCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	if !service.cancels.Register(queryID, cancel) {
		return domain.NewError(domain.ErrCodeQueryIdConflict, map[string]interface{}{"query_id": queryID},
			"query_id already in flight: "+queryID)
	}
	defer service.cancels.Unregister(queryID)
	if leaseable {
		defer service.leases.drop(queryID)
	}
	return cancellationError(fn(execCtx))
}

// cancellationError maps an execution error onto the wire contract: a
// cancelled or deadline-exceeded context becomes query.cancelled,
// anything else (including a coded domain error) passes through
// untouched.
func cancellationError(err error) error {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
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
	err = service.cancellable(ctx, spec.QueryID, true, func(execCtx context.Context) error {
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
	err = service.cancellable(ctx, request.QueryID, true, func(execCtx context.Context) error {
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
	err = service.cancellable(ctx, request.QueryID, false, func(execCtx context.Context) error {
		var applyErr error
		result, applyErr = conn.ApplyChanges(execCtx, request.ChangeSet)
		return applyErr
	})
	return result, err
}

// ExportRequest is the wire form of one file export: the query spec
// (the tab's filter and order) plus the target format, path, and
// encoding options. The path comes from the client's save dialog; the
// server does no UI. An empty path is the browser channel: the server
// writes its own temp file and the result carries a one-shot download
// token, with Filename naming the attachment.
type ExportRequest struct {
	domain.QuerySpec
	Format   string               `json:"format"`
	Path     string               `json:"path"`
	Filename string               `json:"filename,omitempty"`
	Options  domain.ExportOptions `json:"options,omitempty"`
}

// UnmarshalJSON overrides the embedded QuerySpec's decoder, which
// would otherwise consume the request itself and drop Format/Path.
func (request *ExportRequest) UnmarshalJSON(data []byte) error {
	if err := request.QuerySpec.UnmarshalJSON(data); err != nil {
		return err
	}
	var tail struct {
		Format   string               `json:"format"`
		Path     string               `json:"path"`
		Filename string               `json:"filename,omitempty"`
		Options  domain.ExportOptions `json:"options"`
	}
	if err := json.Unmarshal(data, &tail); err != nil {
		return err
	}
	request.Format = tail.Format
	request.Path = tail.Path
	request.Filename = tail.Filename
	request.Options = tail.Options
	return nil
}

// Export streams every row matching the spec into a local file.
// Cancellation matches Exec: a request carrying a query_id can be
// aborted with query.cancel — the loop stops and the partial file is
// removed.
func (service *Service) Export(ctx context.Context, request ExportRequest) (domain.ExportResult, error) {
	// The concurrency gate: a full gate rejects softly (the window's
	// failed row can retry) instead of multiplying the resource load.
	select {
	case service.exportSlots <- struct{}{}:
		defer func() { <-service.exportSlots }()
	default:
		return domain.ExportResult{}, domain.NewError(domain.ErrCodeExportBusy,
			map[string]any{"limit": exportConcurrencyLimit}, "")
	}
	spec := request.QuerySpec
	conn, err := service.resolver.Connect(ctx, spec.ConnID)
	if err != nil {
		return domain.ExportResult{}, err
	}
	// An empty path is the browser channel: the server picks its own
	// temp file, and a successful run registers the one-shot download.
	tempMode := request.Path == ""
	if tempMode {
		request.Path = exportdownloads.TempPath(request.Format)
	}
	// The duration gate rides the run context: past the line the
	// deadline cancellation aborts the loop and deletes the partial
	// file, exactly as a Stop does.
	runCtx, cancelClock := context.WithTimeout(ctx, exportDurationLimit)
	defer cancelClock()
	var result domain.ExportResult
	if spec.QueryID != "" {
		exportprogress.Create(spec.QueryID)
		defer exportprogress.Delete(spec.QueryID)
	}
	err = service.cancellable(runCtx, spec.QueryID, true, func(execCtx context.Context) error {
		var exportErr error
		// The driver reports through the callback; the registry keeps
		// the count readable across the wire (query.export_progress).
		result, exportErr = conn.Export(execCtx, spec, request.Format, request.Path, request.Options,
			func(delta int64) {
				if counter := exportprogress.Counter(spec.QueryID); counter != nil {
					counter.Add(delta)
				}
			})
		return exportErr
	})
	if err == nil && tempMode {
		token := uuid.NewString()
		exportdownloads.Register(token, result.Path, request.Filename)
		result.Download = "/export/download?token=" + token
	}
	return result, err
}

// ExportProgress reports how far the named export has written. Unknown
// or finished ids answer with the zero progress and running=false.
// Delete runs one defer turn after the registry exit, so a poll in
// the closing window still reads the final count with running=false;
// past the delete the no-op zero applies.
func (service *Service) ExportProgress(ctx context.Context, request CancelRequest) (domain.ExportProgress, error) {
	return domain.ExportProgress{
		RowsWritten: exportprogress.Get(request.QueryID),
		Running:     service.cancels.Has(request.QueryID),
	}, nil
}

// CancelRequest names an in-flight query.
type CancelRequest struct {
	QueryID string `json:"query_id"`
}

// Cancel aborts an in-flight query. Cancelling an unknown or finished
// query succeeds as a no-op.
func (service *Service) Cancel(ctx context.Context, request CancelRequest) (struct{}, error) {
	service.cancels.Cancel(request.QueryID)
	return struct{}{}, nil
}

// RenewRequest advances the presence proof of in-flight read queries.
type RenewRequest struct {
	QueryIDs []string `json:"query_ids"`
}

// Renew advances the lease of the named in-flight queries. Unknown or
// finished ids renew as a no-op — only ids with a call in flight gain
// a record, so a renewal racing a finished call never leaves an
// orphaned entry behind.
func (service *Service) Renew(ctx context.Context, request RenewRequest) (struct{}, error) {
	inFlight := service.cancels.Active()
	active := make(map[string]struct{}, len(inFlight))
	for _, id := range inFlight {
		active[id] = struct{}{}
	}
	tracked := make([]string, 0, len(request.QueryIDs))
	for _, id := range request.QueryIDs {
		if _, ok := active[id]; ok {
			tracked = append(tracked, id)
		}
	}
	service.leases.renew(tracked)
	return struct{}{}, nil
}
