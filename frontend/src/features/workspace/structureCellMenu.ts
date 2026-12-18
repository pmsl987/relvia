/**
 * The structure grids' cell-menu factory: the shared menu actions
 * (clipboard copy and paste, the staged-cell reverts, the row verbs)
 * built once per tab against the tab's own words and verbs, in the
 * slot order the entry grammar fixes (menu.ts). The mechanism (the
 * scope snapshot and the dispatch) stays with useDraftMenu; the
 * remove and restore slots merge their single and batch forms over
 * the spanning selection.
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
import { countedLabel, useDraftMenu, type MenuEntry, type MenuItem, type MenuIO, type MenuScope } from '@/components/grid/draft/menu'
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
  /** The open-time invalidation signal — the ledger's epoch; a reload
   *  or a reshape between open and pick voids the snapshot. */
  stamp: () => unknown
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
   *  default states and move verbs). */
  prepend?: MenuItem[]
  append?: MenuItem[]
}

export function structureCellMenu(io: StructureCellMenuIO): {
  scope: Ref<MenuScope<number> | null>
  open: (payload: CellMenuPayload) => void
  items: MenuEntry<number>[]
  /** The pick-time staleness test: the snapshot's open-time stamp
   *  against the ledger's current epoch. */
  stale: (scope: MenuScope<number>) => boolean
} {
  const menuIO: MenuIO<number> = {
    locked: io.locked,
    rowAt: io.rowAt,
    stamp: io.stamp,
    revert: {
      fieldOf: io.fieldOf,
      stagedFieldsOf: io.stagedFieldsOf,
    },
  }
  const { scope, open } = useDraftMenu<number>(menuIO)
  const stale = (picked: MenuScope<number>): boolean => picked.stamp !== io.stamp()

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
    // One remove slot: the batch removes its bucket, a lone click
    // removes the row — and the slot stays when the selection spans a
    // bucket while the clicked row itself sits deleted (the bucket is
    // the verb's target, not the clicked row).
    visible: (target) => io.stageable() && (!target.rowDeleted || target.removeBatchIds !== null),
    label: (target) =>
      target.removeBatchIds
        ? io.t(io.words.removeMany, { count: target.removeBatchIds.length })
        : io.t(io.words.remove),
    run: (target) => {
      if (target.removeBatchIds) io.removeMany(target.removeBatchIds)
      else io.removeOne(target.rowId)
    },
  }
  const restore: MenuItem = {
    verb: io.words.undelete,
    icon: Undo2,
    // The remove slot's pair: the batch restores its bucket, a lone
    // deleted row restores itself.
    visible: (target) => io.stageable() && (target.rowDeleted || target.restoreBatchIds !== null),
    label: (target) =>
      countedLabel(io.t, io.words.undelete, io.words.restoreMany, target.restoreBatchIds?.length ?? 0),
    run: (target) => {
      if (target.restoreBatchIds) io.restoreMany(target.restoreBatchIds)
      else io.restoreOne(target.rowId)
    },
  }

  const items: MenuEntry<number>[] = [
    // --- clipboard ---
    copy,
    paste,
    { verb: 'structure.menu.divider1', divider: true },
    // --- cell edits ---
    ...(io.prepend ?? []),
    revertCell,
    revertCells,
    { verb: 'structure.menu.divider2', divider: true },
    // --- row verbs ---
    add,
    insert,
    removeMerged,
    restore,
    ...(io.append ?? []),
  ]

  return { scope, open, items, stale }
}
