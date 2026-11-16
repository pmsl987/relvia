/**
 * Relation CRUD orchestration for the relations view: the connect
 * gesture and cardinality quick-edit subscriptions, the edit-dialog
 * draft, delete, and clear — each with optimistic updates and rollback
 * plus the shared error surface. The host renders; this owns the calls.
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRelationsStore } from '@/stores/relations'
import { RpcError } from '@/api/rpc'
import { rpcErrorMessage } from '@/lib/errors'
import { uuid } from '@/lib/id'
import { onErConnect, onErUpdate, type AuthoringTarget } from './erAuthoring'
import { saveRelation, deleteRelation } from '@/api/relation'
import { deriveType, relationEndpoints } from '@/lib/relationModel'
import type { Relation } from '@/api/relation'

/** Localize a coded RPC error, fall back to the raw message. */
function rpcFailureMessage(error: unknown): string {
  return error instanceof RpcError
    ? rpcErrorMessage(error)
    : error instanceof Error
      ? error.message
      : String(error)
}

function endpointPairOf(a: AuthoringTarget, b: AuthoringTarget): [string, string] {
  const pair = [
    `${a.connectionId}.${a.schema}.${a.table}.${a.column}`,
    `${b.connectionId}.${b.schema}.${b.table}.${b.column}`,
  ].sort()
  return [pair[0], pair[1]]
}

function isSelfReference(a: AuthoringTarget, b: AuthoringTarget): boolean {
  return a.connectionId === b.connectionId && a.schema === b.schema && a.table === b.table
}

export function useRelationCrud() {
  const { t } = useI18n()
  const relationsStore = useRelationsStore()

  const saveError = ref('')
  const allRelations = computed(() => relationsStore.relations)

  // --- connect gesture: a new relation between two picked endpoints ---
  async function connectColumns(
    from: AuthoringTarget,
    fromCard: '1' | 'N',
    to: AuthoringTarget,
  ): Promise<void> {
    const nextPair = endpointPairOf(from, to)
    const duplicate = allRelations.value.some((relation) => {
      const [fromEnd, toEnd] = relationEndpoints(relation)
      const pair = endpointPairOf(
        { ...fromEnd, column: relation.from_column },
        { ...toEnd, column: relation.to_column },
      )
      return pair[0] === nextPair[0] && pair[1] === nextPair[1]
    })
    if (duplicate) {
      saveError.value = t('relations.duplicate')
      return
    }
    if (isSelfReference(from, to)) {
      saveError.value = t('relations.selfRefNotSupported')
      return
    }
    const relation: Relation = {
      id: uuid(),
      from_connection_id: from.connectionId,
      from_schema: from.schema,
      from_table: from.table,
      from_column: from.column,
      from_card: fromCard,
      to_connection_id: to.connectionId,
      to_schema: to.schema,
      to_table: to.table,
      to_column: to.column,
      to_card: '1',
      type: deriveType(fromCard, '1'),
      name: '',
      note: '',
    }
    try {
      const saved = await saveRelation(relation)
      relationsStore.upsertRelation(saved)
      await relationsStore.ensureTables([from, to])
    } catch (error) {
      console.error('[relation] save failed:', error)
      saveError.value = rpcFailureMessage(error)
    }
  }

  onErConnect((from, fromCard, to) => void connectColumns(from, fromCard, to))

  // Quick-edit: flip one endpoint's card; the other keeps its value, the
  // type is re-derived server-side. A failed save rolls the flip back.
  onErUpdate(async (relationId, side, card) => {
    const existing = relationsStore.relations.find((relation) => relation.id === relationId)
    if (!existing) return
    const previousCard = side === 'from' ? existing.from_card : existing.to_card
    const previousType = existing.type
    if (side === 'from') existing.from_card = card
    else existing.to_card = card
    existing.type = deriveType(existing.from_card, existing.to_card)
    try {
      const saved = await saveRelation(existing)
      relationsStore.upsertRelation(saved)
    } catch (error) {
      if (side === 'from') existing.from_card = previousCard
      else existing.to_card = previousCard
      existing.type = previousType
      saveError.value = rpcFailureMessage(error)
      console.error('[relation] cardinality update failed:', error)
    }
  })

  // --- edit dialog: a draft copy; save mirrors the quick-edit rollback ---
  const draft = ref<Relation | null>(null)

  function beginEdit(relation: Relation): void {
    draft.value = { ...relation }
  }

  function setDraftCard(side: 'from' | 'to', card: '1' | 'N'): void {
    if (!draft.value) return
    if (side === 'from') draft.value.from_card = card
    else draft.value.to_card = card
  }

  async function saveDraft(): Promise<void> {
    if (!draft.value) return
    const existing = relationsStore.relations.find((relation) => relation.id === draft.value!.id)
    if (existing) {
      const previous = {
        from_card: existing.from_card,
        to_card: existing.to_card,
        name: existing.name,
        type: existing.type,
      }
      existing.from_card = draft.value.from_card
      existing.to_card = draft.value.to_card
      existing.name = draft.value.name
      existing.type = deriveType(existing.from_card, existing.to_card)
      try {
        const saved = await saveRelation(existing)
        relationsStore.upsertRelation(saved)
      } catch (error) {
        Object.assign(existing, previous)
        console.error('[relation] update failed:', error)
        saveError.value = rpcFailureMessage(error)
      }
    }
    draft.value = null
  }

  async function removeRelation(id: string): Promise<void> {
    try {
      await deleteRelation(id)
    } catch (error) {
      console.error('[relation] delete failed:', error)
      saveError.value = rpcFailureMessage(error)
      await relationsStore.loadRelations()
      return
    }
    relationsStore.removeRelation(id)
  }

  const confirmingClear = ref(false)

  /** Delete every relation (confirmed by dialog). */
  async function clearRelations(): Promise<void> {
    confirmingClear.value = false
    if (allRelations.value.length === 0) return
    try {
      await Promise.all(allRelations.value.map((relation) => deleteRelation(relation.id)))
    } catch (error) {
      console.error('[relation] clear failed:', error)
    }
    // Reload from the server so partial failures stay visible instead of
    // silently desyncing the local list.
    await relationsStore.loadRelations()
  }

  return {
    saveError,
    allRelations,
    connectColumns,
    draft,
    beginEdit,
    setDraftCard,
    saveDraft,
    removeRelation,
    confirmingClear,
    clearRelations,
  }
}
