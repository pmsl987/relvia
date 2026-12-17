<script setup lang="ts">
/**
 * The grid's canvas data region (`data-region="canvas"`): one bitmap
 * glued to the viewport paints the visible cells while rows stay out
 * of the DOM. The scroll container keeps its full content size, so
 * native scrolling, the scrollbars and the container-level event
 * routing (press/click resolving through `cellAt`) are untouched —
 * the bitmap rides the scroll offsets and repaints per frame.
 *
 * Slice 1 (plan §9 phase 4): plain text, truncation, the frozen pane
 * and scroll sync — row tones, zebra, NULL/binary styling, PK/FK
 * marks, the changed-cells tint and magnitude alignment. Column icons,
 * checkbox cells, the header-drag ghost offset and the flash
 * animations stay DOM-side until the next slices; a host passing
 * cellEditor/cellIcon keeps the DOM region for now.
 *
 * Colors come from a hidden probe element carrying the exact classes
 * and color-mix recipes the DOM body paints — computed styles hand
 * back the browser's own resolution (oklch, oklab mixing, alpha
 * variants), so the bitmap matches the CSS by construction instead of
 * re-deriving token arithmetic.
 */
import { onBeforeUnmount, ref, watch } from 'vue'
import { useSettingsStore } from '@/stores/settings'
import { binaryLabel, cellDisplay, cellMarks, isBinaryValue } from '@/lib/cellDisplay'
import { isMagnitudeType } from '@/lib/mysqlTypes'
import { ROW_HEIGHT } from './columnSizing'
import type { BodyDecorations } from './contract'
import type { CellSet } from './cellSelection'

interface GridView {
  column: { name: string; type: string }
  index: number
  left: number
  width: number
  pinned: boolean
}
interface RowItem {
  index: number
  start: number
}

const props = defineProps<{
  /** The scroll element — the bitmap glues to its live offsets and
   *  repaints on its scroll events. */
  viewport: HTMLElement | null
  rows: unknown[][]
  /** The rendered column set: the pinned pane in full plus the
   *  scrolled window (the DOM body's own list). */
  gridCells: GridView[]
  /** The virtual row window. */
  virtualRows: RowItem[]
  focusedCell: { row: number; column: number } | null
  /** The machine's row tones and column marks — the same projection
   *  the DOM body reads. Its identity changes whenever a paint input
   *  (hover, focus, selection, the ghost column) moves. */
  decorations: BodyDecorations
  /** The fill draft's text override — the machine query the DOM
   *  cells route their value through. */
  previewText: (row: number, index: number, value: unknown) => unknown
  changedCells?: CellSet
  deletedRows?: Set<number>
}>()

const settings = useSettingsStore()
const canvasEl = ref<HTMLCanvasElement | null>(null)
const probeEl = ref<HTMLElement | null>(null)

// --- palette ------------------------------------------------------------

interface Palette {
  background: string
  foreground: string
  nullForeground: string
  fkForeground: string
  rowLine: string
  columnLine: string
  font: string
  fontSize: number
  /** Scrolled cells: the translucent tones the DOM classes paint. */
  tone: { deleted: string; moved: string; focused: string; hovered: string }
  zebra: string
  changed: string
  /** Frozen cells: the opaque single-mix recipes of frozenCellBg. */
  frozen: {
    base: string
    zebra: string
    deleted: string
    focused: string
    hovered: string
  }
}

let paletteCache: { key: string; value: Palette } | null = null

/** Recipe strings resolve to rgb() once each. The cache clears with
 *  the palette: the same recipe resolves differently under another
 *  theme, so a stale entry would outlive the flip. */
const mixCache = new Map<string, string>()

function resolveColor(recipe: string): string {
  const cached = mixCache.get(recipe)
  if (cached) return cached
  const probe = probeEl.value
  if (!probe) return '#000'
  probe.style.backgroundColor = recipe
  const resolved = getComputedStyle(probe).backgroundColor
  mixCache.set(recipe, resolved)
  return resolved
}

function palette(): Palette {
  const probe = probeEl.value
  if (!probe) throw Error('palette probe missing')
  const fontStyle = getComputedStyle(probe.querySelector<HTMLElement>('[data-pal="font"]')!)
  // The class list flips with the theme pack and dark mode; the font
  // size with the UI scale. Either invalidates the resolved colors.
  const key =
    document.documentElement.className +
    '|' +
    fontStyle.fontSize +
    '|' +
    settings.nullStyle +
    '|' +
    settings.rowStripe
  if (paletteCache?.key === key) return paletteCache.value
  mixCache.clear()
  // Text tokens live on `color`, the line tokens on their border side;
  // everything else is a background.
  const read = (
    name: string,
    property: 'backgroundColor' | 'color' | 'borderBottomColor' | 'borderLeftColor' = 'backgroundColor',
  ): string =>
    getComputedStyle(probe.querySelector<HTMLElement>(`[data-pal="${name}"]`)!)[property]
  const frozenStack = (base: string, token: string, part: number): string =>
    resolveColor(`color-mix(in oklab, ${token} ${part}%, ${base})`)
  const value: Palette = {
    background: read('background'),
    foreground: read('foreground', 'color'),
    nullForeground: read('nullForeground', 'color'),
    fkForeground: read('fkForeground', 'color'),
    rowLine: read('rowLine', 'borderBottomColor'),
    columnLine: read('columnLine', 'borderLeftColor'),
    font: fontStyle.fontFamily,
    fontSize: Number.parseFloat(fontStyle.fontSize),
    tone: {
      deleted: read('deleted'),
      moved: read('moved'),
      focused: read('focused'),
      hovered: read('hovered'),
    },
    zebra: read('zebra'),
    changed: read('changed'),
    frozen: {
      base: resolveColor('var(--card)'),
      zebra: frozenStack('var(--card)', 'var(--muted)', 30),
      deleted: frozenStack('var(--card)', 'var(--error)', 15),
      focused: frozenStack('var(--card)', 'var(--primary)', 10),
      hovered: frozenStack('var(--card)', 'var(--muted)', 40),
    },
  }
  paletteCache = { key, value }
  return value
}

/** A frozen cell's opaque background — frozenCellBg's decision tree.
 *  The fill-pending and changed stacks compose over whichever base
 *  the tone picked, so those combinations resolve on demand; the
 *  browser accepts a resolved rgb() nested inside color-mix. */
function frozenBg(
  pal: Palette,
  tone: string | null,
  zebra: boolean,
  fillPending: boolean,
  changed: boolean,
): string {
  let key = tone ?? (zebra ? 'zebra' : 'base')
  if (fillPending) key += '+fill'
  if (changed) key += '+changed'
  const cached = mixCache.get('frozen/' + key)
  if (cached) return cached
  const { frozen } = pal
  let color =
    tone === 'row-deleted'
      ? frozen.deleted
      : tone === 'row-focused'
        ? frozen.focused
        : tone === 'row-hovered'
          ? frozen.hovered
          : zebra
            ? frozen.zebra
            : frozen.base
  if (fillPending) color = resolveColor(`color-mix(in oklab, var(--primary) 7%, ${color})`)
  if (changed) color = resolveColor(`color-mix(in oklab, var(--success) 15%, ${color})`)
  mixCache.set('frozen/' + key, color)
  return color
}

// --- draw ---------------------------------------------------------------

let raf = 0

function schedule(): void {
  if (raf) return
  raf = requestAnimationFrame(() => {
    raf = 0
    draw()
  })
}

const CELL_PADDING = 8

function draw(): void {
  const canvas = canvasEl.value
  const el = props.viewport
  if (!canvas || !el) return
  const width = el.clientWidth
  const height = el.clientHeight
  if (!width || !height) return
  const dpr = window.devicePixelRatio || 1
  const bw = Math.round(width * dpr)
  const bh = Math.round(height * dpr)
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw
    canvas.height = bh
    canvas.style.width = width + 'px'
    canvas.style.height = height + 'px'
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const pal = palette()
  const scrollLeft = el.scrollLeft
  const scrollTop = el.scrollTop
  // Glue the bitmap to the scrollport: absolute at the content origin,
  // shifted back by the live offsets every frame.
  canvas.style.transform = `translate(${scrollLeft}px, ${scrollTop}px)`
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.fillStyle = pal.background
  ctx.fillRect(0, 0, width, height)

  // The pane's right edge: scrolled columns clip against it exactly as
  // the sticky pane covers them in the DOM.
  let paneRight = 0
  for (const view of props.gridCells) {
    if (view.pinned) paneRight = Math.max(paneRight, view.left + view.width)
  }

  // Layer 1 — row bands: the tone, else the zebra stripe. The border
  // sits inside the row box, so the band is one pixel short.
  for (const row of props.virtualRows) {
    const y = row.start - scrollTop
    if (y + ROW_HEIGHT <= 0 || y >= height) continue
    const index = row.index
    const tone = props.decorations.rowTone(index)
    const zebra = !tone && settings.rowStripe && index % 2 === 1
    const fill = tone
      ? tone === 'row-deleted'
        ? pal.tone.deleted
        : tone === 'row-moved'
          ? pal.tone.moved
          : tone === 'row-focused'
            ? pal.tone.focused
            : pal.tone.hovered
      : zebra
        ? pal.zebra
        : null
    if (fill) {
      ctx.fillStyle = fill
      ctx.fillRect(0, y, width, ROW_HEIGHT - 1)
    }
  }

  // Layer 2 — the changed cells' translucent tint, stacked over the
  // band the same way the cell class stacks over the row's.
  if (props.changedCells) {
    ctx.fillStyle = pal.changed
    for (const view of props.gridCells) {
      if (view.pinned) continue // frozen cells tint via their own recipe
      const x = view.left - scrollLeft
      if (x + view.width <= 0 || x >= width) continue
      for (const row of props.virtualRows) {
        const y = row.start - scrollTop
        if (y + ROW_HEIGHT <= 0 || y >= height) continue
        if (props.changedCells.get(row.index)?.has(view.index)) {
          ctx.fillRect(x, y, view.width, ROW_HEIGHT - 1)
        }
      }
    }
  }

  // Layer 3 — separators: every row's bottom line and every column's
  // left edge but the first.
  ctx.fillStyle = pal.rowLine
  for (const row of props.virtualRows) {
    const y = row.start - scrollTop
    if (y + ROW_HEIGHT <= 0 || y >= height) continue
    ctx.fillRect(0, y + ROW_HEIGHT - 1, width, 1)
  }
  ctx.fillStyle = pal.columnLine
  for (const view of props.gridCells) {
    if (view.left === 0) continue
    const x = (view.pinned ? view.left : view.left - scrollLeft) + 0.5
    if (x < 0 || x >= width) continue
    ctx.fillRect(x, 0, 1, height)
  }

  // Layer 4 — text. The focused cell's glyphs belong to the DOM editor
  // overlay; the bitmap skips them the way the DOM cell does.
  for (const row of props.virtualRows) {
    const y = row.start - scrollTop
    if (y + ROW_HEIGHT <= 0 || y >= height) continue
    const index = row.index
    const tone = props.decorations.rowTone(index)
    const zebra = !tone && settings.rowStripe && index % 2 === 1
    for (const view of props.gridCells) {
      const x = view.pinned ? view.left : view.left - scrollLeft
      if (x + view.width <= 0 || x >= width) continue
      if (!view.pinned && x < paneRight) continue // slides under the pane
      const cell = props.focusedCell
      if (cell && cell.row === index && cell.column === view.index) continue

      if (view.pinned) {
        ctx.fillStyle = frozenBg(
          pal,
          tone,
          zebra,
          props.decorations.isMarked(index, view.index, 'fill-pending'),
          props.changedCells?.get(index)?.has(view.index) ?? false,
        )
        ctx.fillRect(x, y, view.width, ROW_HEIGHT - 1)
      }

      const value = props.previewText(index, view.index, props.rows[index]?.[view.index] ?? null)
      const text = isBinaryValue(value)
        ? binaryLabel(value)
        : cellMarks(cellDisplay(value, settings.nullStyle))
      if (!text) continue

      const marks = props.decorations.columnMarks(view.index)
      const nullMarked = !isBinaryValue(value) && cellDisplay(value, settings.nullStyle) === 'NULL'
      ctx.save()
      ctx.beginPath()
      ctx.rect(x, y, view.width, ROW_HEIGHT - 1)
      ctx.clip()
      ctx.fillStyle = nullMarked
        ? pal.nullForeground
        : marks.includes('foreign-key')
          ? pal.fkForeground
          : pal.foreground
      ctx.font = `${nullMarked ? 'italic ' : ''}${marks.includes('primary-key') ? '600 ' : ''}${pal.fontSize}px ${pal.font}`
      const right = isMagnitudeType(view.column.type)
      ctx.textAlign = right ? 'right' : 'left'
      const textX = right ? x + view.width - CELL_PADDING : x + CELL_PADDING
      const textY = y + ROW_HEIGHT / 2
      ctx.fillText(text, textX, textY)
      if (marks.includes('foreign-key')) {
        // The dashed underline: strokes honor the dash, fills do not.
        const labelWidth = ctx.measureText(text).width
        ctx.strokeStyle = pal.fkForeground
        ctx.lineWidth = 1
        ctx.setLineDash([2, 2])
        ctx.beginPath()
        const from = right ? textX - labelWidth : textX
        ctx.moveTo(from + 0.5, textY + pal.fontSize * 0.6)
        ctx.lineTo(from + labelWidth + 0.5, textY + pal.fontSize * 0.6)
        ctx.stroke()
        ctx.setLineDash([])
      }
      ctx.restore()
    }
  }
}

// --- wiring -------------------------------------------------------------

watch(
  () => [
    props.rows,
    props.gridCells,
    props.virtualRows,
    props.focusedCell,
    props.decorations,
    props.changedCells,
    props.deletedRows,
    settings.nullStyle,
    settings.rowStripe,
  ],
  schedule,
)

let observer: ResizeObserver | undefined
let observed: HTMLElement | null = null

watch(
  () => props.viewport,
  (el, previous) => {
    if (previous) {
      previous.removeEventListener('scroll', schedule)
      observer?.unobserve(previous)
    }
    observed = el
    if (!el) return
    el.addEventListener('scroll', schedule, { passive: true })
    observer ??= new ResizeObserver(schedule)
    observer.observe(el)
    schedule()
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  if (raf) cancelAnimationFrame(raf)
  if (observed) observed.removeEventListener('scroll', schedule)
  observer?.disconnect()
})
</script>

<template>
  <canvas
    ref="canvasEl"
    class="pointer-events-none absolute left-0 top-0"
    aria-hidden="true"
  ></canvas>
  <!-- The palette probe: computed styles resolve only while displayed,
       so it hides by geometry instead of `display`. -->
  <div
    ref="probeEl"
    class="pointer-events-none absolute h-0 w-0 overflow-hidden invisible"
    aria-hidden="true"
  >
    <div class="bg-background" data-pal="background"></div>
    <div class="text-foreground" data-pal="foreground"></div>
    <div class="text-muted-foreground/60 italic" data-pal="nullForeground"></div>
    <div class="text-primary" data-pal="fkForeground"></div>
    <div class="border-b border-(--grid-line)" data-pal="rowLine"></div>
    <div class="border-l border-border/25" data-pal="columnLine"></div>
    <span class="font-mono text-data" data-pal="font">0</span>
    <div class="bg-error/12" data-pal="deleted"></div>
    <div class="bg-muted/50" data-pal="moved"></div>
    <div class="bg-primary/10" data-pal="focused"></div>
    <div class="bg-muted/40" data-pal="hovered"></div>
    <div class="bg-muted/30" data-pal="zebra"></div>
    <div class="bg-success/12" data-pal="changed"></div>
  </div>
</template>
