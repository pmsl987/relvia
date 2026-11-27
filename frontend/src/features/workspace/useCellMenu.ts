/**
 * The grid's cell context menu: relation jumps lead, the staging
 * actions follow, and the planned copy/filter groups fold into
 * submenus. The scope projection — which cells and rows each
 * action targets, the spanning selection kept by an in-range
 * right-click or the clicked cell alone — lives here; the verbs
 * are the edit buffer's staging primitives, shared with the
 * keyboard path (the Delete key batches the same way).
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Copy, FileSpreadsheet, Filter, FilterX } from 'lucide-vue-next'
import type { SelectionScope } from '@/components/data/useCellInteraction'
import { copyText } from '@/lib/clipboard'
import { useDraftRowDelete } from '@/components/data/draft-grid/verbs'
import { useEndpointJump } from './useEndpointJump'
import { useTableEdit } from './useTableEdit'

interface CellMenuPayload {
  x: number
  y: number
  row: number
  column: string
  value: unknown
  selectionText: string | null
  selection: SelectionScope | null
}

export function useCellMenu(
  context: () => {
    primaryKeys: string[]
    columns: { name: string }[]
    edit: ReturnType<typeof useTableEdit>
    targets: ReturnType<typeof useEndpointJump>['jumpTargets']
    openDialog: ReturnType<typeof useEndpointJump>['openDialog']
  },
) {
  const { t } = useI18n()

  const cellMenu = ref<CellMenuPayload | null>(null)

  /** The staging actions' target set: the spanning selection kept by an
   *  in-range right-click, else the clicked cell alone. An empty set
   *  hides its action; copy, relation jumps and filters stay
   *  clicked-cell — they read one value. */
  const menuScope = computed(() => {
    const menu = cellMenu.value
    if (!menu) {
      return { nullCells: [], stagedCells: [], deletableRows: [], stagedRows: [] }
    }
    const { edit, primaryKeys } = context()
    const buffer = edit.buffer.value
    const deleted = edit.deletedRows.value
    // The scope's cells come as data indexes in display order (pins
    // reorder; the list, not an interval, is the selection's truth).
    const scope = menu.selection
    if (!scope) {
      return {
        nullCells:
          !primaryKeys.includes(menu.column) && !deleted.has(menu.row)
            ? [{ row: menu.row, column: menu.column }]
            : [],
        stagedCells: buffer.get(menu.row)?.has(menu.column)
          ? [{ row: menu.row, column: menu.column }]
          : [],
        deletableRows: deleted.has(menu.row) ? [] : [menu.row],
        stagedRows: deleted.has(menu.row) ? [menu.row] : [],
      }
    }
    const columns = context().columns
    const nullCells: Array<{ row: number; column: string }> = []
    const stagedCells: Array<{ row: number; column: string }> = []
    for (const cell of scope.cells) {
      const column = columns[cell.column]?.name
      // Set-null on a primary key is a provable failure (a key is
      // never null) — the verb excludes it; a direct edit stages a
      // value and the database adjudicates. Deleted rows carry no
      // staged cells, so their buffer probe misses on its own.
      if (!column || primaryKeys.includes(column)) continue
      if (!deleted.has(cell.row)) nullCells.push({ row: cell.row, column })
      if (buffer.get(cell.row)?.has(column)) stagedCells.push({ row: cell.row, column })
    }
    const deletableRows: number[] = []
    const stagedRows: number[] = []
    for (const row of scope.rows) {
      if (deleted.has(row)) stagedRows.push(row)
      else deletableRows.push(row)
    }
    return { nullCells, stagedCells, deletableRows, stagedRows }
  })

  /** Plural label once the scope holds more than one target. */
  function scopeLabel(count: number, one: string, many: string): string {
    return count > 1 ? t(many, { count }) : t(one)
  }

  /** Explicit NULL entry (Navicat-style): typing can only clear to ''
   *  or NULL by the column-type rule; NULL-as-data goes through here. */
  function setCellNull(): void {
    if (menuScope.value) context().edit.stageNulls(menuScope.value.nullCells)
    cellMenu.value = null
  }

  /** Drop the scope cells' staged edits; only offered where one exists. */
  function undoCellEdit(): void {
    if (menuScope.value) context().edit.unstageCells(menuScope.value.stagedCells)
    cellMenu.value = null
  }

  /** Ctrl/Cmd+Delete and the menu entries share the staging
   *  primitives. The key batch-stages a spanning selection
   *  (idempotent — the menu's undo-delete is the way back), toggles a
   *  single row; the bare Delete clears cell values instead. */
  const onRowDelete = useDraftRowDelete(() => {
    const { edit } = context()
    return {
      rowIdAt: (rowIndex) => rowIndex,
      deleteOne: (row) => edit.stageDelete(row),
      restoreOne: (row) => edit.unstageDelete(row),
      deletedOf: (row) => edit.deletedRows.value.has(row),
      deleteMany: (rows) => edit.stageDeletes(rows),
    }
  })

  function deleteMenuRows(): void {
    if (menuScope.value) context().edit.stageDeletes(menuScope.value.deletableRows)
    cellMenu.value = null
  }

  function undeleteMenuRows(): void {
    if (menuScope.value) context().edit.unstageDeletes(menuScope.value.stagedRows)
    cellMenu.value = null
  }

  function onPlainCellMenu(payload: CellMenuPayload): void {
    cellMenu.value = payload
  }

  /** Copy the spanning selection as TSV — the menu's discoverable path
   *  for the range copy; Ctrl+C on the grid is the fast one. */
  function copySelection(): void {
    const target = cellMenu.value
    if (target?.selectionText) copyText(target.selectionText)
    cellMenu.value = null
  }

  // Relation jumps lead the menu: one target goes straight in, 2+ fold
  // into a submenu so the top level never grows with the graph.
  const cellJumpTargets = computed(() => {
    const menu = cellMenu.value
    return menu ? context().targets(menu.column, menu.value) : []
  })

  /** Menu pick: close the menu, preview the target in the dialog. */
  function jumpToTarget(target: (typeof cellJumpTargets.value)[number]): void {
    cellMenu.value = null
    context().openDialog(target)
  }

  // TODO(phase-4): implement the copy and filter actions — the entries
  // below are shells grouped into submenus until they land.
  const cellMenuGroups = [
    {
      key: 'copy',
      items: ['copyValue', 'copyRowCsv'] as const,
      icons: { copyValue: Copy, copyRowCsv: FileSpreadsheet } as const,
    },
    {
      key: 'filter',
      items: ['filterByValue', 'filterNull'] as const,
      icons: { filterByValue: Filter, filterNull: FilterX } as const,
    },
  ]

  return {
    cellMenu,
    menuScope,
    scopeLabel,
    setCellNull,
    undoCellEdit,
    onRowDelete,
    deleteMenuRows,
    undeleteMenuRows,
    onPlainCellMenu,
    copySelection,
    cellJumpTargets,
    jumpToTarget,
    cellMenuGroups,
  }
}
