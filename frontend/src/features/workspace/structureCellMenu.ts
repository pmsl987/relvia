/**
 * The structure grids' cell-menu factory: the shared verb vocabulary
 * (clipboard copy and paste, the staged-cell reverts, the row verbs)
 * built once per tab against the tab's own words and verbs. The
 * mechanism (the scope snapshot and the dispatch) stays with
 * useDraftMenu; this owns the entries. Two list shapes: the fields
 * grid merges its remove verb over the spanning selection, the
 * indexes and foreign keys grids carry the batch entries separately.
 */

import type { Ref } from 'vue'
import {
  ClipboardPaste,
  Copy,
  CornerDownRight,
  Plus,
  Trash2,
  Undo2,
} from 'lucide-vue-next'
import { useDraftMenu, type MenuItem, type MenuIO, type MenuScope } from '@/components/grid/draft/menu'
import type { CellMenuPayload } from '@/components/grid/contract'
import { copyText } from '@/lib/clipboard'

export interface StructureCellMenuIO {
  t: (key: string, params?: Record<string, unknown>) => string
  /** The staging gate — a locked surface keeps the menu from opening. */
  locked: () => boolean
  /** The staging verbs' availability — true shows the gated entries
   *  (the complement of the lock: a locked surface or a running apply
   *  leaves only the ungated copy). */
  stageable: () => boolean
  rowAt: (rowIndex: number) => { id: number; deleted: boolean; isNew: boolean } | null
  /** The column's draft field (the revert targets; the text verbs'
   *  whitelist reads the same map). */
  fieldOf: (column: string) => string | null
  stagedFieldsOf: (rowId: number) => Set<string>
  add: () => void
  insertBefore: (rowId: number) => void
  removeOne: (rowId: number) => void
  removeMany: (ids: number[]) => void
  restoreOne: (rowId: number) => void
  restoreMany: (ids: number[]) => void
  unstageCell: (rowId: number, field: string) => void
  unstageCells: (cells: Array<{ rowId: number; field: string }>) => void
  /** The clipboard stage (the assembly's one copy). */
  pasteIntoCell: (scope: MenuScope) => void | Promise<void>
  /** The remove verb's list shape ('merged' — the fields grid). */
  removeEntry: 'merged' | 'split'
  /** The tab's i18n words for the row verbs. */
  words: {
    add: string
    insert: string
    remove: string
    removeMany: string
    restoreMany: string
    undelete: string
  }
  /** The tab's own entries around the shared run (the fields grid's
   *  default states and seat verbs). */
  prepend?: MenuItem[]
  append?: MenuItem[]
}

export function structureCellMenu(io: StructureCellMenuIO): {
  scope: Ref<MenuScope<number> | null>
  open: (payload: CellMenuPayload) => void
  items: MenuItem[]
} {
  const menuIO: MenuIO<number> = {
    locked: io.locked,
    rowAt: io.rowAt,
    revert: {
      fieldOf: io.fieldOf,
      stagedFieldsOf: io.stagedFieldsOf,
    },
  }
  const { scope, open } = useDraftMenu<number>(menuIO)

  const copy: MenuItem = {
    verb: 'cellMenu.copy',
    icon: Copy,
    label: () => io.t('cellMenu.copy'),
    run: (target) => {
      copyText(target.text)
    },
  }
  const paste: MenuItem = {
    verb: 'structure.menu.paste',
    icon: ClipboardPaste,
    visible: () => io.stageable(),
    label: () => io.t('structure.menu.paste'),
    run: (target) => {
      void io.pasteIntoCell(target)
    },
  }
  const revertCell: MenuItem = {
    verb: 'structure.menu.revertCell',
    icon: Undo2,
    visible: (target) => io.stageable() && target.unstageCell !== null,
    label: () => io.t('structure.menu.revertCell'),
    run: (target) => {
      if (target.unstageCell) io.unstageCell(target.unstageCell.rowId, target.unstageCell.field)
    },
  }
  const revertCells: MenuItem = {
    verb: 'structure.menu.revertCells',
    icon: Undo2,
    visible: (target) => io.stageable() && target.unstageCellBatch !== null,
    label: (target) => io.t('structure.menu.revertCells', { count: target.unstageCellBatch?.length ?? 0 }),
    run: (target) => {
      io.unstageCells(target.unstageCellBatch ?? [])
    },
  }
  const add: MenuItem = {
    verb: io.words.add,
    icon: Plus,
    visible: () => io.stageable(),
    label: () => io.t(io.words.add),
    run: () => io.add(),
  }
  const insert: MenuItem = {
    verb: io.words.insert,
    icon: CornerDownRight,
    visible: (target) => io.stageable() && !target.rowDeleted,
    label: () => io.t(io.words.insert),
    run: (target) => io.insertBefore(target.rowId),
  }
  const removeMerged: MenuItem = {
    verb: io.words.remove,
    icon: Trash2,
    visible: (target) => io.stageable() && !target.rowDeleted,
    label: (target) =>
      target.removeBatchIds
        ? io.t(io.words.removeMany, { count: target.removeBatchIds.length })
        : io.t(io.words.remove),
    run: (target) => {
      if (target.removeBatchIds) io.removeMany(target.removeBatchIds)
      else io.removeOne(target.rowId)
    },
  }
  const remove: MenuItem = {
    verb: io.words.remove,
    icon: Trash2,
    visible: (target) => io.stageable() && !target.rowDeleted,
    label: () => io.t(io.words.remove),
    run: (target) => io.removeOne(target.rowId),
  }
  const removeMany: MenuItem = {
    verb: io.words.removeMany,
    icon: Trash2,
    visible: (target) => io.stageable() && target.removeBatchIds !== null,
    label: (target) => io.t(io.words.removeMany, { count: target.removeBatchIds?.length ?? 0 }),
    run: (target) => {
      io.removeMany(target.removeBatchIds ?? [])
    },
  }
  const restoreMany: MenuItem = {
    verb: io.words.restoreMany,
    icon: Undo2,
    visible: (target) => io.stageable() && target.restoreBatchIds !== null,
    label: (target) => io.t(io.words.restoreMany, { count: target.restoreBatchIds?.length ?? 0 }),
    run: (target) => {
      io.restoreMany(target.restoreBatchIds ?? [])
    },
  }
  const undelete: MenuItem = {
    verb: io.words.undelete,
    icon: Undo2,
    visible: (target) => io.stageable() && target.rowDeleted,
    label: () => io.t(io.words.undelete),
    run: (target) => io.restoreOne(target.rowId),
  }

  const items: MenuItem[] =
    io.removeEntry === 'merged'
      ? [
          copy,
          paste,
          ...(io.prepend ?? []),
          revertCell,
          revertCells,
          add,
          insert,
          removeMerged,
          undelete,
          restoreMany,
          ...(io.append ?? []),
        ]
      : [
          copy,
          paste,
          ...(io.prepend ?? []),
          revertCell,
          revertCells,
          removeMany,
          restoreMany,
          add,
          insert,
          remove,
          undelete,
          ...(io.append ?? []),
        ]

  return { scope, open, items }
}
