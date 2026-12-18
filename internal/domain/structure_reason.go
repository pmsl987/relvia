package domain

// StructurePlanReason codes one plan refusal's cause: the driver
// attaches it to structure.plan_conflict / structure.plan_failed
// params as reason_code and the client renders the matching locale
// entry. The registry is the single source; the driver package's
// exhaustive scan test keeps call-site literals registered.
const (
	// Columns (structure.plan_conflict).
	StructureReasonNameEmpty       = "name_empty"
	StructureReasonTypeInvalid     = "type_invalid"
	StructureReasonModifierInvalid = "modifier_invalid"
	StructureReasonTypeMissing     = "type_missing"
	StructureReasonOriginMissing   = "origin_missing"
	StructureReasonOriginDuplicate = "origin_duplicate"
	StructureReasonRenameCollision = "rename_collision"
	StructureReasonNameExists      = "name_exists"
	StructureReasonPkAutoIncrement = "pk_auto_increment"
	// ValueInvalid is the columns/indexes/checks shared value gate: a
	// staged value that could splice clause text into the rendered
	// statement (a non-bare-word charset or collation, an on-update
	// clause outside the CURRENT_TIMESTAMP whitelist, an expression
	// with unbalanced parentheses or a comment marker).
	StructureReasonValueInvalid = "value_invalid"
	// Indexes (structure.plan_conflict).
	StructureReasonIndexNameEmpty       = "index_name_empty"
	StructureReasonIndexNameExists      = "index_name_exists"
	StructureReasonIndexRenameCollision = "index_rename_collision"
	StructureReasonIndexOriginMissing   = "index_origin_missing"
	StructureReasonIndexPrimaryReserved = "index_primary_reserved"
	StructureReasonIndexPartsEmpty      = "index_parts_empty"
	StructureReasonIndexColumnMissing   = "index_column_missing"
	StructureReasonIndexKindInvalid     = "index_kind_invalid"
	StructureReasonIndexKindUnique      = "index_kind_unique"
	StructureReasonIndexKindUnsupported = "index_kind_unsupported"
	// Foreign keys (structure.plan_conflict).
	StructureReasonConstraintNameEmpty     = "constraint_name_empty"
	StructureReasonConstraintNameExists    = "constraint_name_exists"
	StructureReasonConstraintColumnMissing = "constraint_column_missing"
	StructureReasonConstraintOriginMissing = "constraint_origin_missing"
	StructureReasonConstraintColumnClaimed = "constraint_column_claimed"
	StructureReasonReferenceInvalid        = "reference_invalid"
	StructureReasonReferenceTableMissing   = "reference_table_missing"
	StructureReasonReferenceColumnMissing  = "reference_column_missing"
	StructureReasonEngineUnsupported       = "engine_unsupported"
	StructureReasonActionInvalid           = "action_invalid"
	// Checks (structure.plan_conflict).
	StructureReasonCheckNameEmpty       = "check_name_empty"
	StructureReasonCheckNameExists      = "check_name_exists"
	StructureReasonCheckOriginMissing   = "check_origin_missing"
	StructureReasonCheckExpressionEmpty = "check_expression_empty"
	// Triggers (structure.plan_conflict).
	StructureReasonTriggerNameEmpty     = "trigger_name_empty"
	StructureReasonTriggerNameExists    = "trigger_name_exists"
	StructureReasonTriggerOriginMissing = "trigger_origin_missing"
	StructureReasonTriggerBodyEmpty     = "trigger_body_empty"
	StructureReasonTriggerTimingInvalid = "trigger_timing_invalid"
	StructureReasonTriggerEventInvalid  = "trigger_event_invalid"
	// Table options (structure.plan_conflict).
	StructureReasonTableAutoIncrementInvalid = "table_auto_increment_invalid"
	StructureReasonTableCollationMismatch    = "table_collation_mismatch"
	StructureReasonTableOptionWordInvalid    = "table_option_word_invalid"
	// Plan failures (structure.plan_failed).
	StructureReasonTableMissing = "table_missing"
	StructureReasonNotBaseTable = "not_base_table"
)

// StructurePlanReasons enumerates the registry: the exhaustive test's
// baseline (one entry per reason code, no extras).
var StructurePlanReasons = []string{
	StructureReasonNameEmpty,
	StructureReasonTypeInvalid,
	StructureReasonModifierInvalid,
	StructureReasonTypeMissing,
	StructureReasonOriginMissing,
	StructureReasonOriginDuplicate,
	StructureReasonRenameCollision,
	StructureReasonNameExists,
	StructureReasonPkAutoIncrement,
	StructureReasonValueInvalid,
	StructureReasonIndexNameEmpty,
	StructureReasonIndexNameExists,
	StructureReasonIndexRenameCollision,
	StructureReasonIndexOriginMissing,
	StructureReasonIndexPrimaryReserved,
	StructureReasonIndexPartsEmpty,
	StructureReasonIndexColumnMissing,
	StructureReasonIndexKindInvalid,
	StructureReasonIndexKindUnique,
	StructureReasonIndexKindUnsupported,
	StructureReasonConstraintNameEmpty,
	StructureReasonConstraintNameExists,
	StructureReasonConstraintColumnMissing,
	StructureReasonConstraintOriginMissing,
	StructureReasonConstraintColumnClaimed,
	StructureReasonReferenceInvalid,
	StructureReasonReferenceTableMissing,
	StructureReasonReferenceColumnMissing,
	StructureReasonEngineUnsupported,
	StructureReasonActionInvalid,
	StructureReasonCheckNameEmpty,
	StructureReasonCheckNameExists,
	StructureReasonCheckOriginMissing,
	StructureReasonCheckExpressionEmpty,
	StructureReasonTriggerNameEmpty,
	StructureReasonTriggerNameExists,
	StructureReasonTriggerOriginMissing,
	StructureReasonTriggerBodyEmpty,
	StructureReasonTriggerTimingInvalid,
	StructureReasonTriggerEventInvalid,
	StructureReasonTableAutoIncrementInvalid,
	StructureReasonTableCollationMismatch,
	StructureReasonTableOptionWordInvalid,
	StructureReasonTableMissing,
	StructureReasonNotBaseTable,
}
