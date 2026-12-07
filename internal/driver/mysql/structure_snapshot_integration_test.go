package mysql

import (
	"context"

	"github.com/ykan821/kingfisher/internal/domain"
)

// planFromCurrent reads the table's snapshot and plans the draft against
// it — the integration tests' stand-in for a client that just loaded
// the page: the base is the table the server holds at call time.
func planFromCurrent(ctx context.Context, conn *Conn, schema, table string, draft domain.StructureDraft) (domain.StructurePlan, error) {
	snapshot, err := conn.ReadStructureSnapshot(ctx, schema, table)
	if err != nil {
		return domain.StructurePlan{}, err
	}
	return conn.PlanStructureChange(ctx, snapshot, draft)
}

// applyFromCurrent plans the draft against a fresh snapshot and applies
// with the given hash — the mirror of planFromCurrent.
func applyFromCurrent(ctx context.Context, conn *Conn, schema, table string, draft domain.StructureDraft, confirmHash string) (domain.StructureApplyResult, error) {
	snapshot, err := conn.ReadStructureSnapshot(ctx, schema, table)
	if err != nil {
		return domain.StructureApplyResult{}, err
	}
	return conn.ApplyStructureChange(ctx, snapshot, draft, confirmHash)
}
