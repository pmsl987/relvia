// Package structure plans and applies table-structure edits: the
// draft-to-plan review channel and the stop-on-failure apply channel,
// both through pooled driver connections.
package structure

import (
	"context"
	"errors"

	"github.com/ykan821/kingfisher/internal/domain"
	"github.com/ykan821/kingfisher/internal/service/cancel"
	"github.com/ykan821/kingfisher/internal/service/connector"
)

// Service runs structure plans and applies through the resolver.
type Service struct {
	resolver *connector.Resolver
	cancels  *cancel.Registry
}

// New builds the structure service over a shared cancel registry.
func New(resolver *connector.Resolver, cancels *cancel.Registry) *Service {
	return &Service{resolver: resolver, cancels: cancels}
}

// PlanRequest is the wire form of a plan call: the snapshot the client
// loaded (the diff base, and the table's identity) plus the
// whole-table draft.
type PlanRequest struct {
	ConnID   string                   `json:"connection_id"`
	Snapshot domain.StructureSnapshot `json:"snapshot"`
	domain.StructureDraft
}

// Plan renders the draft's statements against the client's snapshot —
// the review surface; nothing executes here.
func (service *Service) Plan(ctx context.Context, request PlanRequest) (domain.StructurePlan, error) {
	conn, err := service.resolver.Connect(ctx, request.ConnID)
	if err != nil {
		return domain.StructurePlan{}, err
	}
	return conn.PlanStructureChange(ctx, request.Snapshot, request.StructureDraft)
}

// ReadRequest is the wire form of a snapshot read: the target table.
type ReadRequest struct {
	ConnID string `json:"connection_id"`
	Schema string `json:"schema"`
	Table  string `json:"table"`
}

// Read returns the table's whole current state as the snapshot the
// client holds and later sends back with each plan and apply.
func (service *Service) Read(ctx context.Context, request ReadRequest) (domain.StructureSnapshot, error) {
	conn, err := service.resolver.Connect(ctx, request.ConnID)
	if err != nil {
		return domain.StructureSnapshot{}, err
	}
	return conn.ReadStructureSnapshot(ctx, request.Schema, request.Table)
}

// ApplyRequest is the wire form of an apply call: the same payload the
// reviewed plan came from, plus the plan's confirmation hash. query_id
// makes the run cancellable (statements already executed stay
// executed; DDL commits implicitly).
type ApplyRequest struct {
	ConnID      string                   `json:"connection_id"`
	QueryID     string                   `json:"query_id,omitempty"`
	ConfirmHash string                   `json:"confirm_hash"`
	Snapshot    domain.StructureSnapshot `json:"snapshot"`
	domain.StructureDraft
}

// Apply replans, verifies the hash, and runs the statements in order,
// stopping at the first failure. The report is data, not an error:
// a failed statement answers in the result with its coded error.
func (service *Service) Apply(ctx context.Context, request ApplyRequest) (domain.StructureApplyResult, error) {
	conn, err := service.resolver.Connect(ctx, request.ConnID)
	if err != nil {
		return domain.StructureApplyResult{}, err
	}
	var result domain.StructureApplyResult
	err = service.cancellable(ctx, request.QueryID, func(execCtx context.Context) error {
		var applyErr error
		result, applyErr = conn.ApplyStructureChange(execCtx, request.Snapshot,
			request.StructureDraft, request.ConfirmHash)
		return applyErr
	})
	return result, err
}

// cancellable runs fn under a cancellable context when a query_id is
// supplied, mapping a cancelled run onto the wire's query.cancelled
// contract (spec-api §5 — one verb for every cancellable call).
func (service *Service) cancellable(ctx context.Context, queryID string, fn func(ctx context.Context) error) error {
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
