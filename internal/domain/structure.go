package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
)

// Statement kinds of a structure plan (display vocabulary).
const (
	StructureKindAdd    = "add"
	StructureKindDrop   = "drop"
	StructureKindModify = "modify"
	StructureKindRename = "rename"
)

// Consequence tiers of one planned statement: metadata-only work,
// a table rebuild, or a change that can lose data.
const (
	StructureTierInstant  = "instant"
	StructureTierRebuild  = "rebuild"
	StructureTierDataLoss = "data_loss"
)

// StructureColumn is one column of a structure draft: the six edited
// attributes plus Origin, the live column name this row edits (""
// means a new column; a rename is Name differing from a non-empty
// Origin).
type StructureColumn struct {
	Origin   string  `json:"origin"`
	Name     string  `json:"name"`
	Type     string  `json:"type"`
	Nullable bool    `json:"nullable"`
	// Default follows the wire's three-state convention: nil = no
	// clause, "NULL" = DEFAULT NULL (identical to nil on a nullable
	// column — older servers report the explicit spelling), "" =
	// DEFAULT ''.
	Default *string `json:"default,omitempty"`
	Comment string  `json:"comment"`
	// Primary marks the row as a member of the draft's primary key:
	// the marked rows in draft order (by final name) are the intended
	// key. Live key membership resolves through the claiming rows (a
	// rename carries the key with the column); equal keys plan no key
	// clauses.
	Primary bool `json:"primary,omitempty"`
}

// StructureDraft carries a whole-table draft against one live table:
// the column rows, plus the table comment when the draft edits it
// (nil = untouched). The client never sends SQL; the server re-reads
// the live table and renders the statements itself.
type StructureDraft struct {
	TableComment *string            `json:"table_comment,omitempty"`
	Columns      []StructureColumn `json:"columns"`
}

// StructurePrecheck is one risk count run while planning (a full-scan
// COUNT the user initiates by planning a narrowing change).
type StructurePrecheck struct {
	Kind  string `json:"kind"` // "rows_over_length" | "null_rows"
	Count int64  `json:"count"`
}

// StructureStatement is one ALTER of a plan: the rendered SQL, its
// statement kind, the column it edits (display name), its tier, and
// the risk counts run while planning (a statement may carry more than
// one — a narrowing and a NOT NULL tightening together).
type StructureStatement struct {
	Kind      string               `json:"kind"`
	Column    string               `json:"column"`
	Sql       string               `json:"sql"`
	Tier      string               `json:"tier"`
	Prechecks []StructurePrecheck `json:"prechecks,omitempty"`
}

// StructurePlan is the review surface of one draft: every statement in
// execution order, the worst tier among them, and the confirmation
// hash apply must echo back.
type StructurePlan struct {
	Statements  []StructureStatement `json:"statements"`
	WorstTier   string               `json:"worst_tier"`
	ConfirmHash string               `json:"confirm_hash"`
}

// ConfirmHash derives a plan's confirmation token: one SHA-256 over
// the statements' SQL in execution order. Apply replans and compares —
// a live table that changed underneath the review yields a different
// hash and the apply refuses.
func ConfirmHash(statements []string) string {
	digest := sha256.Sum256([]byte(strings.Join(statements, "\n")))
	return hex.EncodeToString(digest[:])
}

// Statement outcomes of a structure apply.
const (
	StructureStatusApplied = "applied"
	StructureStatusFailed  = "failed"
	StructureStatusSkipped = "skipped"
)

// StructureStatementStatus reports one statement's outcome; a failed
// statement carries the coded error shape the edit channel uses.
type StructureStatementStatus struct {
	Index  int    `json:"index"`
	Status string `json:"status"`
	Error  *Error `json:"error,omitempty"`
}

// StructureApplyResult reports a run that stopped on purpose (failure
// or clean end): every statement's status, applied count first. DDL
// commits implicitly — applied statements stay applied regardless of
// what later statements did; transport-level failures (cancellation
// among them) surface as errors instead, with the live table as the
// only record of how far the run reached.
type StructureApplyResult struct {
	Statuses []StructureStatementStatus `json:"statuses"`
	Applied  int                        `json:"applied"`
}
