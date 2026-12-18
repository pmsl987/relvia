package domain

import "fmt"

// Error is the structured error crossing transport boundaries.
// Code is stable and translated client-side; params feed the translation;
// detail is a developer-facing message.
type Error struct {
	Code   string                 `json:"code"`
	Params map[string]interface{} `json:"params,omitempty"`
	Detail string                 `json:"detail,omitempty"`
}

// Error implements the error interface.
func (e *Error) Error() string {
	if e.Detail != "" {
		return fmt.Sprintf("%s: %s", e.Code, e.Detail)
	}
	return e.Code
}

// NewError builds a coded error.
func NewError(code string, params map[string]interface{}, detail string) *Error {
	return &Error{Code: code, Params: params, Detail: detail}
}

// Stable error codes (see the segment table in docs/spec-api.md).
const (
	ErrCodeConnNotFound   = "conn.not_found"
	ErrCodeConnInvalid    = "conn.invalid"
	ErrCodeConnCredential = "conn.credential_unavailable"
	// conn.read_only: a write the connection's own switch cannot cover
	// (the transaction-only read-only mode does not bind DDL).
	ErrCodeConnReadOnly      = "conn.read_only"
	ErrCodeDriverUnknown     = "driver.unknown"
	ErrCodeDriverDial        = "driver.dial_failed"
	ErrCodeDriverPing        = "driver.ping_failed"
	ErrCodeDriverQuery       = "driver.query_failed"
	ErrCodeRpcBadParams      = "rpc.bad_params"
	ErrCodeRpcInternal       = "rpc.internal"
	ErrCodeRpcUnknownMethod  = "rpc.unknown_method"
	ErrCodeRelationNotFound  = "relation.not_found"
	ErrCodeRelationInvalid   = "relation.invalid"
	ErrCodeRelationEndpoint  = "relation.endpoint_missing"
	ErrCodeRelationDuplicate = "relation.duplicate"
	ErrCodeQueryApplyFailed  = "query.apply_failed"
	ErrCodeQueryCancelled    = "query.cancelled"
	// query.id_conflict: a call arrived with a query_id already in
	// flight; the slot is not handed over.
	ErrCodeQueryIdConflict = "query.id_conflict"
	// export.busy: the export concurrency gate is full; the caller
	// retries when a running export finishes or is stopped.
	ErrCodeExportBusy = "export.busy"
	// structure.plan_failed: the draft cannot be planned against the
	// current table (not a base table, unreadable, and the like).
	ErrCodeStructurePlanFailed = "structure.plan_failed"
	// structure.plan_conflict: the draft disagrees with the current table
	// (an origin column vanished, a rename collides, a generated column
	// submitted for editing).
	ErrCodeStructurePlanConflict = "structure.plan_conflict"
	// structure.drifted: apply replanned a different statement set than
	// the reviewed one; the plan must be re-reviewed.
	ErrCodeStructureDrifted = "structure.drifted"
)
