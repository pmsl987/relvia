// Package structure plans and applies table-structure edits: the
// draft-to-plan review channel and the stop-on-failure apply channel,
// both through pooled driver connections.
package structure

import (
	"context"

	"github.com/ykan821/relvia/internal/domain"
	"github.com/ykan821/relvia/internal/service/cancel"
	"github.com/ykan821/relvia/internal/service/connector"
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
	err = service.cancels.Call(ctx, request.QueryID, func(execCtx context.Context) error {
		var applyErr error
		result, applyErr = conn.ApplyStructureChange(execCtx, request.Snapshot,
			request.StructureDraft, request.ConfirmHash)
		return applyErr
	})
	return result, err
}
