/**
 * Cell-interaction state machine for DataTable: the focused cell, the
 * rectangular selection, the drag that spans it, the column pick and
 * the edit session. Every rule about how these states combine lives
 * here; the component keeps rendering and lifecycle only.
 *
 * Two checkpoints carry the invariants:
 * - setFocus / clearFocus / moveFocus are the only writers of the
 *   focused cell. A focus move settles the edit session first —
 *   commit, or abort mid-IME — and drops the column pick. The blur
 *   path cannot do this: the input unmounts on the change, and a
 *   removed element never fires blur.
 * - setSelection / extendSelection / clearSelection are the only
 *   writers of the selection anchor and extent.
 *
 * Focus sovereignty: a cell press is always preventDefault'ed (a
 * press inside the focused input is native caret territory). The
 * browser resolves a press's focus from the hit-tested element while
 * our input is not yet mounted — a blank-spot press resolves to the
 * body, lands after our own focus() and steals the caret. Prevented,
 * the grid is the only focus authority.
 */
import { computed, nextTick, ref, watch, type Ref } from 'vue'
import type { ResultColumn } from '@/api/query'
import { copyText } from '@/lib/clipboard'

/** Live projection of the focused cell for the preview dock: emitted
 *  on focus change and on every value move while editing. */
export interface FocusedProjection {
  row: number
  column: string
  type: string
  editable: boolean
  value: unknown
}

/** The props slice the machine reads (pass the component's props —
 *  reactive access keeps the watches live). */
export interface CellInteractionProps {
  editable?: boolean
  rows: unknown[][]
  columns: ResultColumn[]
  primaryKey?: string
  deletedRows?: Set<number>
  hiddenColumns?: string[]
  dataEpoch?: number
}

/** The rectangular region spanned by anchor and extent; column indices
 *  address the full column array, same basis as the row arrays. */
export interface SelectionRange {
  r1: number
  r2: number
  c1: number
  c2: number
}

/** Outbound events; the component wraps its emit. */
export interface CellInteractionEvents {
  cellEdit: (payload: { row: number; column: string; text: string }) => void
  cellFocus: (cell: FocusedProjection | null) => void
  cellMenu: (payload: {
    x: number
    y: number
    row: number
    column: string
    value: unknown
    selectionText: string | null
    selection: SelectionRange | null
  }) => void
  rowDelete: (payload: { row: number; selection: SelectionRange | null }) => void
  columnFill: (payload: { key: string; column: string; x: number; y: number }) => void
}

export interface CellInteractionHost {
  props: CellInteractionProps
  events: CellInteractionEvents
  /** The scroll container: the machine queries it for the focused
   *  cell's input (container query, not a per-item ref — virtual rows
   *  remount and would null it). */
  viewport: Ref<HTMLElement | null>
  /** The header row: the column-fill entry anchors under its cells. */
  header: Ref<HTMLElement | null>
  /** Focus-mode cell text: NULL drops to empty — the caret must not
   *  sit inside a literal 'NULL' (typing would stage it). */
  focusDisplay: (value: unknown) => string
}

/** True between a press and its release — only a press that started
 *  on a plain cell (not the focused input) arms the drag. The drag
 *  starts only past the dead zone AND past the delay window (or on a
 *  wide swipe): a quick click twitches 5–15px well within 120ms, and
 *  with 28px rows that crosses into a neighboring cell — reading it
 *  as a drag left selections the user never made. */
const DRAG_DEAD_ZONE_PX = 4
const DRAG_SWIPE_PX = 16
const DRAG_DELAY_MS = 120

export function useCellInteraction(host: CellInteractionHost) {
  const { props } = host

  const focusedCell = ref<{ row: number; column: number } | null>(null)
  const selectionAnchor = ref<{ row: number; column: number } | null>(null)
  const selectionExtent = ref<{ row: number; column: number } | null>(null)
  // Column and cell selection are mutually exclusive (Excel parity):
  // the last pick wins.
  const selectedColumn = ref<number | null>(null)

  const editing = ref(false)
  const composing = ref(false)
  // The edit session's draft is the single source the input is bound
  // to while editing — binding the cell's stored value instead would
  // re-apply it on every mid-typing re-render and wipe the keystroke
  // that caused the render (the "first char vanishes" trap of
  // controlled inputs). Divergence is measured against the baseline:
  // the changed-state ring tracks "actually edited", not "edit mode
  // entered" (F2 alone alters nothing).
  const editDraft = ref('')
  const editBaseline = ref('')
  const editDiverged = ref(false)

  const dragStart = { x: 0, y: 0, t: 0 }
  const dragArmed = ref(false)
  const dragStarted = ref(false)

  /** The rectangular region spanned by anchor and extent; a single
   *  cell is no selection. */
  const selectedRange = computed<SelectionRange | null>(() => {
    const anchor = selectionAnchor.value
    const extent = selectionExtent.value
    if (!anchor || !extent) return null
    if (anchor.row === extent.row && anchor.column === extent.column) return null
    return {
      r1: Math.min(anchor.row, extent.row),
      r2: Math.max(anchor.row, extent.row),
      c1: Math.min(anchor.column, extent.column),
      c2: Math.max(anchor.column, extent.column),
    }
  })

  // --- selection checkpoint: the only writers of anchor and extent ---

  /** Anchor and restart the selection on a single cell (a fresh
   *  press). */
  function setSelection(cell: { row: number; column: number }): void {
    selectionAnchor.value = { ...cell }
    selectionExtent.value = { ...cell }
  }

  /** Move the extent alone (a started drag, a shift extend). */
  function extendSelection(cell: { row: number; column: number }): void {
    selectionExtent.value = { ...cell }
  }

  /** Keyboard extension: the anchor is ensured from the pre-move
   *  focus, the extent lands on the post-move focus. */
  function ensureSelectionAnchor(): void {
    if (!selectionAnchor.value && focusedCell.value) {
      selectionAnchor.value = { ...focusedCell.value }
    }
  }

  function clearSelection(): void {
    selectionAnchor.value = null
    selectionExtent.value = null
  }

  // --- edit session ---

  function editingInput(): HTMLInputElement | null {
    const cell = focusedCell.value
    if (!cell) return null
    return (
      host.viewport.value?.querySelector<HTMLInputElement>(`[data-cell="${cell.row},${cell.column}"] input`) ??
      null
    )
  }

  function beginEdit(): void {
    if (!props.editable) return
    const cell = focusedCell.value
    if (cell && props.deletedRows?.has(cell.row)) return
    // Entering edit is a focus act — focus outranks the selection, so
    // the selection is spent (its tint would fight the editor ring).
    clearSelection()
    const input = editingInput()
    const raw = cell ? (props.rows[cell.row]?.[cell.column] ?? null) : null
    // A NULL cell edits from empty: appending to the 'NULL' placeholder
    // would stage its literal text.
    const initial = host.focusDisplay(raw)
    editing.value = true
    editDraft.value = initial
    editBaseline.value = initial
    editDiverged.value = false
    // Sync the DOM before returning: the typing entry's first keystroke
    // lands before Vue re-renders, so both the stale value and the
    // selected-state readonly must go now, or that keystroke is lost.
    if (input) {
      if (input.value !== initial) input.value = initial
      input.readOnly = false
    }
    // The caret keeps the position its entry left: navigation and a
    // click on a fresh cell land at the tail (the input mounts after
    // the click, so the native caret placement never happens); a click
    // on the already-selected cell parks it at the insertion spot; a
    // dblclick selects the whole value.
  }

  function commitEdit(): void {
    const cell = focusedCell.value
    if (!editing.value || !cell) return
    const column = props.columns[cell.column]
    editing.value = false
    editDiverged.value = false
    // Entering edit without a keystroke changes nothing (a NULL cell's
    // empty draft would otherwise stage '' on a plain F2 + Enter).
    if (column && editDraft.value !== editBaseline.value) {
      host.events.cellEdit({ row: cell.row, column: column.name, text: editDraft.value })
    }
  }

  function cancelEdit(): void {
    editing.value = false
    editDiverged.value = false
  }

  // --- focus checkpoint: the only writers of the focused cell ---

  function setFocus(row: number, column: number): void {
    // A cell focus supersedes the column selection: the finer-grained
    // pick wins, same as Excel.
    selectedColumn.value = null
    const current = focusedCell.value
    // Re-pressing the focused cell keeps the user's caret/selection —
    // the swap-in would otherwise re-select and wipe it. Deliberately
    // before the edit settle: pressing the cell being edited keeps
    // the session.
    if (current && current.row === row && current.column === column) return
    // Leaving an edit by pointer: commit before the focus moves. The
    // blur path cannot cover this — the input is removed from the DOM
    // on the focus change, and a removed element never fires blur.
    // Mid-IME the draft holds pinyin, so the move aborts instead.
    if (editing.value) {
      if (composing.value) cancelEdit()
      else commitEdit()
    }
    focusedCell.value = { row, column }
  }

  /** Dropping the focus entirely (a column pick, Escape from a bare
   *  focus). Commits a dangling edit first — the coordinates are
   *  still valid here, unlike a data refresh, which aborts. */
  function clearFocus(): void {
    if (editing.value) {
      if (composing.value) cancelEdit()
      else commitEdit()
    }
    focusedCell.value = null
  }

  function moveFocus(rowDelta: number, columnDelta: number): void {
    const cell = focusedCell.value
    if (!cell) return
    const row = Math.min(props.rows.length - 1, Math.max(0, cell.row + rowDelta))
    const column = Math.min(
      props.columns.length - 1,
      Math.max(0, cell.column + columnDelta),
    )
    setFocus(row, column)
    // Scroll even when clamped to the same cell: the focus can sit
    // outside the viewport after a scroll, and the boundary stroke is
    // the user's way back.
    void nextTick(() => {
      host.viewport.value
        ?.querySelector(`[data-cell="${row},${column}"]`)
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  }

  // --- pointer actions ---

  /** A press anchors a potential drag (the release-side click that
   *  follows a no-drag press drops it again) and takes the focus
   *  (Excel's active cell); Shift+press spans from the current
   *  anchor. A started drag moves the extent alone — the focus stays
   *  put on the press origin, so the drag never disturbs the caret or
   *  the preview dock. */
  function pressCell(event: MouseEvent, row: number, column: number): void {
    if (event.button !== 0) return
    // A press inside the focused input is native caret/text-selection
    // territory — dragging from there never starts a cell selection.
    if ((event.target as HTMLElement).closest('input')) {
      // A bare press is still a focus act: the selection spends on the
      // press, not on the click that follows (Shift keeps extending).
      if (!event.shiftKey) clearSelection()
      return
    }
    // The press default is ours to skip (see focus sovereignty above).
    event.preventDefault()
    if (event.shiftKey) {
      ensureSelectionAnchor()
      extendSelection({ row, column })
      setFocus(row, column)
      return
    }
    setSelection({ row, column })
    setFocus(row, column)
    dragArmed.value = true
    dragStarted.value = false
    dragStart.x = event.clientX
    dragStart.y = event.clientY
    dragStart.t = event.timeStamp
  }

  function hoverCell(event: MouseEvent, row: number, column: number): void {
    if (!dragArmed.value || !(event.buttons & 1)) return
    if (!dragStarted.value) {
      const dx = event.clientX - dragStart.x
      const dy = event.clientY - dragStart.y
      const distSq = dx * dx + dy * dy
      if (distSq < DRAG_DEAD_ZONE_PX * DRAG_DEAD_ZONE_PX) return
      // Small moves inside the delay window are click twitch; a wide
      // swipe starts immediately no matter how fast.
      if (
        distSq < DRAG_SWIPE_PX * DRAG_SWIPE_PX &&
        event.timeStamp - dragStart.t < DRAG_DELAY_MS
      ) {
        return
      }
      dragStarted.value = true
    }
    extendSelection({ row, column })
  }

  function clickCell(event: MouseEvent, row: number, column: number): void {
    if (!event.shiftKey) clearSelection()
    // Re-clicking the cell being edited keeps the session (setFocus
    // early-returns; re-entering would reset the draft to baseline).
    const sameCell =
      focusedCell.value?.row === row && focusedCell.value?.column === column
    setFocus(row, column)
    // Single click goes straight to edit (Navicat/DataGrip model): a
    // cell you point at is a cell you can type into. Drag-select never
    // lands here (no click on a moved press), Shift+click extends the
    // selection instead (entering edit would spend it), and keyboard
    // navigation keeps the bare selected state — typing there still
    // enters edit.
    if (!event.shiftKey && (!editing.value || !sameCell)) beginEdit()
  }

  /** Double-click enters edit with the whole value selected — the
   *  replace entry, where plain typing appends. */
  function doubleClickCell(): void {
    beginEdit()
    if (editing.value) editingInput()?.select()
  }

  /** Any release ends the drag — including one outside the grid,
   *  which is why the component mounts this on the document, not on
   *  a cell. A press that never crossed the dead zone was a click:
   *  its anchor goes back (the release-side click may not fire — the
   *  twitch moved the up-target to a neighboring cell). */
  function endDrag(): void {
    if (dragArmed.value && !dragStarted.value) clearSelection()
    dragArmed.value = false
    dragStarted.value = false
  }

  /** The drag cannot survive a deactivation (KeepAlive tab switch):
   *  the release will never come. */
  function resetDrag(): void {
    dragArmed.value = false
    dragStarted.value = false
  }

  /** The right-clicked cell is also the anchor: once the menu closes,
   *  keyboard nav and the preview panel continue from it. */
  function contextMenuCell(
    event: MouseEvent,
    column: string,
    columnIndex: number,
    value: unknown,
    rowIndex: number,
  ): void {
    // Windows rule: a right-click inside the spanning selection keeps
    // it — the menu then acts on the selection, whose bounds and TSV
    // ride the payload. An inspection click must not tax finished
    // work; outside a range the click re-anchors as before.
    const range = selectedRange.value
    if (
      range &&
      rowIndex >= range.r1 &&
      rowIndex <= range.r2 &&
      columnIndex >= range.c1 &&
      columnIndex <= range.c2
    ) {
      host.events.cellMenu({
        x: event.clientX,
        y: event.clientY,
        row: rowIndex,
        column,
        value,
        selectionText: selectionText(),
        selection: range,
      })
      return
    }
    clearSelection()
    setFocus(rowIndex, columnIndex)
    host.events.cellMenu({
      x: event.clientX,
      y: event.clientY,
      row: rowIndex,
      column,
      value,
      selectionText: null,
      selection: null,
    })
  }

  /** Clicking a header selects the whole column — the editing
   *  vocabulary (select, then act) that batch column edits build on.
   *  Clearing the cell focus on column select is what routes typing
   *  to the column (the fill entry) instead of the cell editor. */
  function selectColumn(columnIndex: number): void {
    selectedColumn.value = columnIndex
    clearFocus()
    clearSelection()
  }

  // --- keyboard ---

  /** Modifier combos (word jumps, selection extend) keep native caret
   *  behavior — only bare arrows hand over to the grid. */
  function hasModifier(event: KeyboardEvent): boolean {
    return event.shiftKey || event.ctrlKey || event.metaKey || event.altKey
  }

  /** Ctrl/Cmd/Alt combos have no cell meaning in the selected state
   *  (they stay native); in edit they keep the native word-jump
   *  behavior. Shift alone spans the selection. */
  function hasWordModifier(event: KeyboardEvent): boolean {
    return event.ctrlKey || event.metaKey || event.altKey
  }

  /** The selection object as TSV: the range when one spans, else the
   *  focused cell. NULL reads as empty — the clipboard carries
   *  paste-friendly semantics, not the grid's display convention.
   *  Embedded tabs/newlines would break the row/column frame and
   *  collapse to spaces. */
  function selectionText(): string | null {
    const focus = focusedCell.value
    const bounds =
      selectedRange.value ??
      (focus ? { r1: focus.row, r2: focus.row, c1: focus.column, c2: focus.column } : null)
    if (!bounds) return null
    const lines: string[] = []
    for (let row = bounds.r1; row <= bounds.r2; row++) {
      const cells: string[] = []
      for (let column = bounds.c1; column <= bounds.c2; column++) {
        const value = props.rows[row]?.[column]
        cells.push(value === null || value === undefined ? '' : String(value).replace(/[\t\r\n]/g, ' '))
      }
      lines.push(cells.join('\t'))
    }
    return lines.join('\n')
  }

  /** Keydown on the focused cell's input. */
  function cellKeydown(event: KeyboardEvent): void {
    if (!focusedCell.value) return
    // While composing, Enter/Esc/Tab belong to the IME (confirm or
    // cancel the composition), not to the grid — treating them as
    // commit/cancel/reply would rip the edit out mid-composition.
    if (composing.value && ['Enter', 'Escape', 'Tab'].includes(event.key)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      if (editing.value) cancelEdit()
      else {
        clearFocus()
        clearSelection()
      }
      return
    }
    if (event.key === 'F2' || (event.key === 'Enter' && !editing.value)) {
      event.preventDefault()
      beginEdit()
      return
    }
    if (event.key === 'Enter' && editing.value) {
      event.preventDefault()
      commitEdit()
      clearSelection()
      moveFocus(1, 0)
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault() // grid navigation, not focus-chain walking
      if (editing.value) commitEdit()
      clearSelection()
      moveFocus(0, event.shiftKey ? -1 : 1)
      return
    }
    // Ctrl/Cmd+C copies the selection object (range, or the focused
    // cell) as TSV. While editing the caret owns the stroke — native
    // text copy inside the input. Shift/Alt variants stay native.
    if (
      !editing.value &&
      !composing.value &&
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey &&
      (event.key === 'c' || event.key === 'C')
    ) {
      const text = selectionText()
      if (text !== null) {
        event.preventDefault()
        copyText(text)
      }
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      // Vertical arrows never move a single-line input's caret, so they
      // walk the grid in both modes — except mid-IME, where they drive
      // the candidate list. Leaving edit commits first (Tab/Enter rule).
      if (editing.value && (composing.value || hasModifier(event))) return
      event.preventDefault()
      if (editing.value) commitEdit()
      if (event.shiftKey) {
        ensureSelectionAnchor()
      } else {
        clearSelection()
      }
      moveFocus(event.key === 'ArrowDown' ? 1 : -1, 0)
      const moved = focusedCell.value
      if (event.shiftKey && moved) extendSelection(moved)
      return
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      // In edit the horizontal arrows belong to the caret alone (the
      // vertical strokes still walk the grid; leaving edit is
      // Enter/Esc/Tab/click).
      if (editing.value) return
      // Selected state: arrows walk the grid, same as the vertical
      // ones (the caret belongs to the edit state now — moving it
      // invisibly here read as a dead key); Shift spans the
      // selection instead. Word-jump modifiers have no cell meaning
      // in this state and stay native.
      if (hasWordModifier(event)) return
      event.preventDefault()
      const columnDelta = event.key === 'ArrowLeft' ? -1 : 1
      if (event.shiftKey) {
        ensureSelectionAnchor()
        moveFocus(0, columnDelta)
        const moved = focusedCell.value
        if (moved) extendSelection(moved)
      } else {
        clearSelection()
        moveFocus(0, columnDelta)
      }
    }
    // Delete on a focused cell (not editing — the caret owns it there)
    // stages the row's delete; a spanning selection rides along so the
    // host can stage the batch. The host owns the state machine.
    if (event.key === 'Delete' && !editing.value) {
      if (!props.editable || event.ctrlKey || event.metaKey || event.altKey) return
      event.preventDefault()
      host.events.rowDelete({ row: focusedCell.value.row, selection: selectedRange.value })
      return
    }
    // Printable keys and Backspace start an edit at the caret, which
    // navigation left at the tail (append/trim). Clearing a whole
    // value is Ctrl+A + Delete territory, not one stroke.
    if (
      !editing.value &&
      ((event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) ||
        event.key === 'Backspace')
    ) {
      beginEdit()
    }
  }

  /** Live draft sync from the edit input. */
  function editInput(event: Event): void {
    editDraft.value = (event.target as HTMLInputElement).value
    editDiverged.value = editDraft.value !== editBaseline.value
  }

  function editBlur(): void {
    // The edit spec's default: leaving the cell commits it. Esc already
    // dropped out of edit mode; IME composition aborts half-typed input.
    if (editing.value && !composing.value) commitEdit()
  }

  function compositionStart(): void {
    composing.value = true
  }

  function compositionEnd(): void {
    composing.value = false
  }

  /** Document-level keys while a column is picked — the pick cleared
   *  the cell focus, so nothing else owns the keyboard: Escape drops
   *  the pick (its only keyboard exit); a printable stroke or
   *  Backspace opens the Navicat-style fill entry anchored under the
   *  column header, with the stroke as the first character. Strokes
   *  aimed at some control's own input — filter bar, menus, dialogs —
   *  are that control's. */
  function columnKeydown(event: KeyboardEvent): void {
    if (selectedColumn.value === null || editing.value) return
    const target = event.target as HTMLElement | null
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
    ) {
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      selectedColumn.value = null
      return
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return
    if (event.key.length !== 1 && event.key !== 'Backspace') return
    if (!props.editable) return
    const index = selectedColumn.value
    const column = props.columns[index]
    if (!column || column.name === props.primaryKey) return
    event.preventDefault()
    const rect = host.header.value?.querySelector(`[data-col="${index}"]`)?.getBoundingClientRect()
    host.events.columnFill({
      key: event.key === 'Backspace' ? '' : event.key,
      column: column.name,
      x: rect?.left ?? 0,
      y: (rect?.bottom ?? 0) + 6,
    })
  }

  // --- projections and environment rules ---

  // Live projection of the focused cell — the draft while editing,
  // the merged value otherwise — so the preview dock follows
  // keystroke by keystroke, not only on focus arrival.
  const focusedProjection = computed<FocusedProjection | null>(() => {
    const cell = focusedCell.value
    if (!cell) return null
    const column = props.columns[cell.column]
    return {
      row: cell.row,
      column: column?.name ?? '',
      type: column?.type ?? '',
      editable: !!props.editable && !props.deletedRows?.has(cell.row),
      value: editing.value ? editDraft.value : (props.rows[cell.row]?.[cell.column] ?? null),
    }
  })

  watch(focusedProjection, (projection) => {
    host.events.cellFocus(projection)
  })

  // On every focus change: swap in the input with the caret at the
  // end (see editingInput for why a container query).
  watch(focusedCell, (cell) => {
    if (!cell) return
    void nextTick(() => {
      const input = host.viewport.value?.querySelector<HTMLInputElement>(
        `[data-cell="${cell.row},${cell.column}"] input`,
      )
      if (!input) return
      input.focus()
      const end = input.value.length
      input.setSelectionRange(end, end)
    })
  })

  // Rows replaced (new page / refresh): the stored coordinates no
  // longer point at what the user clicked, so everything goes — and
  // a dangling edit aborts rather than committing into stale
  // coordinates. The signal is an explicit epoch, not the rows
  // reference: appends keep the prefix (and the state), a refetch of
  // the same query swaps values in place.
  watch(
    () => props.dataEpoch,
    () => {
      cancelEdit()
      focusedCell.value = null
      selectedColumn.value = null
      clearSelection()
    },
  )

  // Hiding the selected column clears it too — the highlight would
  // otherwise point at nothing.
  watch(
    () => props.hiddenColumns,
    (hidden) => {
      if (selectedColumn.value === null) return
      if (hidden && hidden.includes(props.columns[selectedColumn.value]?.name)) {
        selectedColumn.value = null
      }
    },
  )

  return {
    // state (rendering and the dev probe read these)
    focusedCell,
    editing,
    composing,
    editDraft,
    editBaseline,
    editDiverged,
    selectionAnchor,
    selectionExtent,
    selectedRange,
    selectedColumn,
    dragArmed,
    dragStarted,
    // selection checkpoint (batch consumers; the actions below cover
    // the interactive entries)
    clearSelection,
    // pointer / keyboard actions (template bindings)
    pressCell,
    hoverCell,
    clickCell,
    doubleClickCell,
    contextMenuCell,
    endDrag,
    resetDrag,
    selectColumn,
    cellKeydown,
    columnKeydown,
    selectionText,
    editInput,
    editBlur,
    compositionStart,
    compositionEnd,
  }
}
