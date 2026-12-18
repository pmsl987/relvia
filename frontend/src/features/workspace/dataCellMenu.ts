/**
 * The data grid's cell-menu factory: the entries declared against the
 * page's own verbs, in the slot order the entry grammar fixes
 * (menu.ts). The mechanism (the scope snapshot and the dispatch)
 * stays with useDraftMenu; the current/insert seam stays with the
 * page (the host verbs route the refs). The copy slot reads the
 * spanning selection's TSV or the clicked cell's text; over a mixed
 * selection the delete and restore slots both stay visible — one
 * verb per bucket.
 */

import {
  CircleOff,
  ClipboardPaste,
  Copy,
  Filter,
  FilterX,
  Plus,
  Table2,
  Trash2,
  Undo2,
} from 'lucide-vue-next'
import type { Ref } from 'vue'
import { copyText } from '@/lib/clipboard'
import {
  countedLabel,
  useDraftMenu,
  type MenuCellTarget,
  type MenuEntry,
  type MenuIO,
  type MenuScope,
} from '@/components/grid/draft/menu'
import type { CellMenuPayload } from '@/components/grid/contract'
import type { CoordinateRowRef } from '@/components/grid/draft/refs'
import { parsePasteMatrix } from '@/components/grid/draft/paste'
import type { DataRowRef } from './useTableEdit'
import type { JumpTarget } from './useEndpointJump'

export interface DataCellMenuIO {
  t: (key: string, params?: Record<string, unknown>) => string
  /** The staging gate — the grid's merged editable projection: a
   *  read-only table or a running apply keeps only the ungated
   *  entries. */
  stageable: () => boolean
  /** The staleness test: the pick runs it against the snapshot, and
   *  the paste runs it again after its clipboard read (the await is a
   *  world gap — a page swap or a reload re-indexes the rows). */
  stale: (scope: MenuScope<DataRowRef>) => boolean
  /** The addressed display row, or null (the scope's row identity). */
  rowAt: (rowIndex: number) => { id: DataRowRef; deleted: boolean; isNew: boolean } | null
  revert: MenuIO<DataRowRef>['revert']
  /** The null verb's exclusions: the current key members, and the
   *  staged-delete rows (a deleted row owns its cells). */
  primaryKeys: () => readonly string[]
  stagedDeletedRows: () => Set<number>
  /** The relation jump targets of a cell value, and their dialog. */
  jumpTargets: (column: string, value: unknown) => JumpTarget[]
  openDialog: (target: JumpTarget) => void
  /** The verb bodies (the page's own staging channels). */
  removeRows: (refs: DataRowRef[]) => void
  unstageCellAt: (ref: DataRowRef, field: string) => void
  unstageCellsByTargets: (targets: MenuCellTarget<DataRowRef>[]) => void
  unstageDeletes: (indexes: number[]) => void
  unstageDeleteAt: (ref: DataRowRef) => void
  stageNulls: (cells: Array<{ row: number; column: string }>) => void
  /** The clipboard's text — a refused read returns '' (the paste
   *  pastes nothing). */
  clipboardText: () => Promise<string>
  /** The matrix walk at the menu's anchor cell (the page's seam
   *  routing). */
  pasteMatrixAt: (matrix: string[][], scope: MenuScope<DataRowRef>) => void
  /** The insert block's add verb — the insert-row entry's body. */
  insertRow: () => void
  showPlannedNotice: () => void
}

export function dataCellMenu(io: DataCellMenuIO): {
  scope: Ref<MenuScope<DataRowRef> | null>
  open: (payload: CellMenuPayload) => void
  entries: MenuEntry<DataRowRef>[]
} {
  const { scope, open } = useDraftMenu<DataRowRef>({
    rowAt: io.rowAt,
    revert: io.revert,
  })
  const t = io.t

  /** The cells a set-null may touch: the selection's non-key cells on
   *  current rows, else the clicked cell alone (a key is never null —
   *  a provable failure the verb excludes; deleted rows are owned by
   *  their delete). Insert rows take their key from the user — every
   *  cell is eligible there. */
  function nullEligibleCells(
    target: MenuScope<DataRowRef>,
  ): Array<{ row: number; column: string }> {
    const deleted = io.stagedDeletedRows()
    const cellEligible = (cell: { row: number; column: string }): boolean =>
      io.rowAt(cell.row)?.isNew === true ||
      (!io.primaryKeys().includes(cell.column) && !deleted.has(cell.row))
    if (target.selectedCells.length > 0) return target.selectedCells.filter(cellEligible)
    const clicked = { row: target.rowIndex, column: target.column }
    return cellEligible(clicked) ? [clicked] : []
  }

  /** The clipboard walk: a block pastes cell by cell; a single value
   *  pastes whole into the clicked cell — the menu has no input for
   *  the native single-value paste to fall back on. An empty
   *  clipboard or a refused read pastes nothing, and so does a
   *  snapshot the world left behind during the read. */
  async function pasteAt(target: MenuScope<DataRowRef>): Promise<void> {
    const text = await io.clipboardText()
    if (text === '' || io.stale(target)) return
    io.pasteMatrixAt(parsePasteMatrix(text) ?? [[text]], target)
  }

  const copy: MenuEntry<DataRowRef> = {
    verb: 'cellMenu.copy',
    icon: Copy,
    // One copy slot: the spanning selection's TSV, else the clicked
    // cell's text — an all-empty text copies nothing.
    visible: (target) => target.text !== '',
    label: (target) =>
      target.selectedCells.length > 0 ? t('cellMenu.copySelection') : t('cellMenu.copy'),
    run: (target) => copyText(target.text),
  }
  const paste: MenuEntry<DataRowRef> = {
    verb: 'cellMenu.paste',
    icon: ClipboardPaste,
    visible: () => io.stageable(),
    label: () => t('cellMenu.paste'),
    run: (target) => {
      void pasteAt(target)
    },
  }
  const related: MenuEntry<DataRowRef> = {
    verb: 'cellMenu.related',
    icon: Table2,
    // A jump filters the target table by a current row's value — insert
    // rows have no row to jump from yet.
    visible: (target) =>
      target.rowId.kind === 'coordinate' && io.jumpTargets(target.column, target.value).length > 0,
    label: () => t('cellMenu.related'),
    note: (target) => String(io.jumpTargets(target.column, target.value).length),
    children: (target) =>
      io.jumpTargets(target.column, target.value).map((dialed, index) => ({
        verb: `cellMenu.related.${index}`,
        icon: Table2,
        mono: true,
        label: () => dialed.label,
        run: () => io.openDialog(dialed),
      })),
  }
  const undo: MenuEntry<DataRowRef> = {
    verb: 'cellMenu.undo',
    icon: Undo2,
    visible: (target) =>
      io.stageable() && target.selectedCells.length === 0 && target.unstageCell !== null,
    label: () => t('cellMenu.undo'),
    run: (target) => {
      if (target.unstageCell) io.unstageCellAt(target.rowId, target.unstageCell.field)
    },
  }
  const undoChanges: MenuEntry<DataRowRef> = {
    verb: 'cellMenu.undoChanges',
    icon: Undo2,
    visible: (target) => io.stageable() && (target.unstageCellBatch?.length ?? 0) > 0,
    label: (target) =>
      countedLabel(t, 'cellMenu.undo', 'cellMenu.undoChanges', target.unstageCellBatch?.length ?? 0),
    run: (target) => io.unstageCellsByTargets(target.unstageCellBatch ?? []),
  }
  const setNull: MenuEntry<DataRowRef> = {
    verb: 'cellMenu.setNull',
    icon: CircleOff,
    visible: (target) =>
      io.stageable() && target.selectedCells.length === 0 && nullEligibleCells(target).length === 1,
    label: () => t('cellMenu.setNull'),
    run: (target) => io.stageNulls(nullEligibleCells(target)),
  }
  const setNulls: MenuEntry<DataRowRef> = {
    verb: 'cellMenu.setNulls',
    icon: CircleOff,
    visible: (target) =>
      io.stageable() && target.selectedCells.length > 0 && nullEligibleCells(target).length > 0,
    label: (target) =>
      countedLabel(t, 'cellMenu.setNull', 'cellMenu.setNulls', nullEligibleCells(target).length),
    run: (target) => io.stageNulls(nullEligibleCells(target)),
  }
  const undeleteRow: MenuEntry<DataRowRef> = {
    verb: 'cellMenu.undeleteRow',
    icon: Undo2,
    visible: (target) => io.stageable() && (target.rowDeleted || target.restoreBatchIds !== null),
    label: (target) =>
      countedLabel(
        t,
        'cellMenu.undeleteRow',
        'cellMenu.undeleteRows',
        target.restoreBatchIds?.length ?? 0,
      ),
    run: (target) => {
      // Insert rows carry no current coordinate — the unstage reaches
      // only the current rows of the bucket.
      const rows = (target.restoreBatchIds ?? [])
        .filter((ref): ref is CoordinateRowRef => ref.kind === 'coordinate')
        .map((ref) => ref.index)
      if (rows.length > 0) io.unstageDeletes(rows)
      else io.unstageDeleteAt(target.rowId)
    },
  }
  const deleteRow: MenuEntry<DataRowRef> = {
    // Current rows stage their delete; insert rows drop out of the block.
    verb: 'cellMenu.deleteRow',
    icon: Trash2,
    visible: (target) =>
      io.stageable() &&
      (target.rowId.kind === 'identity' || (!target.rowDeleted || target.removeBatchIds !== null)),
    label: (target) => {
      const count = target.removeBatchIds?.length ?? 1
      if (count > 1) return t('cellMenu.deleteRows', { count })
      return target.rowId.kind === 'identity' ? t('edit.removeRow') : t('cellMenu.deleteRow')
    },
    run: (target) => io.removeRows(target.removeBatchIds ?? [target.rowId]),
  }
  const insertRow: MenuEntry<DataRowRef> = {
    verb: 'edit.addRow',
    icon: Plus,
    visible: () => io.stageable(),
    label: () => t('edit.addRow'),
    run: () => io.insertRow(),
  }
  const filterGroup: MenuEntry<DataRowRef> = {
    verb: 'cellMenu.filter',
    icon: Filter,
    label: () => t('cellMenu.filter'),
    children: () => [
      {
        verb: 'cellMenu.filterByValue',
        icon: Filter,
        muted: true,
        note: () => t('editorMenu.planned'),
        label: () => t('cellMenu.filterByValue'),
        run: () => io.showPlannedNotice(),
      },
      {
        verb: 'cellMenu.filterNull',
        icon: FilterX,
        muted: true,
        note: () => t('editorMenu.planned'),
        label: () => t('cellMenu.filterNull'),
        run: () => io.showPlannedNotice(),
      },
    ],
  }

  const entries: MenuEntry<DataRowRef>[] = [
    // --- clipboard ---
    copy,
    paste,
    { verb: 'dataMenu.divider1', divider: true },
    // --- relation jumps ---
    related,
    { verb: 'dataMenu.divider2', divider: true },
    // --- cell edits ---
    undo,
    undoChanges,
    setNull,
    setNulls,
    { verb: 'dataMenu.divider3', divider: true },
    // --- row verbs ---
    undeleteRow,
    deleteRow,
    insertRow,
    { verb: 'dataMenu.divider4', divider: true },
    // --- the planned placeholder ---
    filterGroup,
  ]

  return { scope, open, entries }
}
