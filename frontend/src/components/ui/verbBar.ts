import type { ComputedRef, Ref } from 'vue'

/** The edit session's verb-surface contract: what an edit verb bar
 *  reads and drives. Hosts assemble it from their session's state and
 *  page-level gates; the verb set grows by contract revision, not
 *  by call sites. */
export interface EditSessionContract {
  /** The staged change count the commit verbs gate on. */
  pending: ComputedRef<number>
  /** True while an apply is in flight — the stop verb's window. */
  applying: Ref<boolean>
  canApply: ComputedRef<boolean>
  canDiscard: ComputedRef<boolean>
  apply(): Promise<void>
  discard(): void
  stop(): void
}
