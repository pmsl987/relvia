/**
 * Relation-endpoint plumbing for one table: which of its columns are
 * endpoints, the right-click jump menu over a cell, and the FK dialog
 * target. The menu's quick path opens the dialog; the full-tab jump
 * (WHERE injection + openTable) is the dialog's second act.
 */
import { computed, ref } from 'vue'
import { useWorkspaceStore } from '@/stores/workspace'
import { useRelationsStore, type ColumnEndpoint } from '@/stores/relations'
import { toSqlLiteral } from './whereParser'

export interface JumpTarget {
  label: string
  connectionId: string
  schema: string
  table: string
  column: string
  value: string
}

/** The identity of the tab whose endpoints these are. */
export interface EndpointHost {
  connectionId: string
  schema: string
  table: string
}

export function useEndpointJump(host: () => EndpointHost) {
  const workspace = useWorkspaceStore()
  const relationsStore = useRelationsStore()

  const isSelf = (endpoint: ColumnEndpoint): boolean => {
    const tab = host()
    return (
      endpoint.connectionId === tab.connectionId &&
      endpoint.schema === tab.schema &&
      endpoint.table === tab.table
    )
  }

  /** Columns of this table that are relation endpoints (FK-style cells). */
  const fkColumns = computed(() => {
    const names = new Set<string>()
    for (const pair of relationsStore.columnPairs) {
      if (isSelf(pair.left)) names.add(pair.left.column)
      if (isSelf(pair.right)) names.add(pair.right.column)
    }
    return [...names]
  })

  const menu = ref<{ targets: JumpTarget[]; x: number; y: number } | null>(null)
  /** The relation cell whose target table is previewed in the dialog. */
  const dialogTarget = ref<JumpTarget | null>(null)

  function onCellMenu(payload: { column: string; value: unknown; event: MouseEvent }): void {
    // A NULL cell has no relation to follow — the menu would mislead.
    if (payload.value === null || payload.value === undefined) return
    const targets: JumpTarget[] = []
    for (const pair of relationsStore.columnPairs) {
      const mine = isSelf(pair.left) ? pair.left : isSelf(pair.right) ? pair.right : null
      if (!mine || mine.column !== payload.column) continue
      const other = mine === pair.left ? pair.right : pair.left
      const label = `${other.table}.${other.column}`
      if (targets.some((target) => target.label === label)) continue
      targets.push({
        label,
        connectionId: other.connectionId,
        schema: other.schema,
        table: other.table,
        column: other.column,
        value: String(payload.value),
      })
    }
    if (targets.length === 0) return
    menu.value = { targets, x: payload.event.clientX, y: payload.event.clientY }
  }

  // Jump injection: replace the target tab's WHERE text (the bar is
  // controlled — writing the state IS the whole mechanism, no race).
  function jumpTo(target: JumpTarget): void {
    menu.value = null
    // The jump filters the target so the matching row is guaranteed to
    // be in the result. The WHERE bar renders the condition — visible
    // and editable.
    if (target.value !== '') {
      workspace.setTabFilter(
        `${target.connectionId}:${target.schema}.${target.table}`,
        `${target.column} = ${toSqlLiteral(target.value)}`,
      )
    }
    workspace.openTable(target.connectionId, target.schema, target.table)
  }

  /** Menu pick previews the target in the dialog (the quick path); the
   *  full-tab jump lives inside the dialog. */
  function openDialog(target: JumpTarget): void {
    menu.value = null
    dialogTarget.value = target
  }

  function closeDialog(): void {
    dialogTarget.value = null
  }

  function dialogOpenInTab(): void {
    const target = dialogTarget.value
    if (!target) return
    dialogTarget.value = null
    jumpTo(target)
  }

  return {
    fkColumns,
    menu,
    closeMenu: () => (menu.value = null),
    onCellMenu,
    dialogTarget,
    openDialog,
    closeDialog,
    dialogOpenInTab,
  }
}
