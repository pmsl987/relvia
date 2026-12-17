<script setup lang="ts">
/**
 * The grid's canvas data region (`data-region="canvas"`): one bitmap
 * glued to the viewport paints the visible cells while rows stay out
 * of the DOM. The scroll container keeps its full content size, so
 * native scrolling, the scrollbars and the container-level event
 * routing (press/click resolving through `cellAt`) are untouched —
 * the bitmap rides the scroll offsets and repaints per frame.
 *
 * Paint inputs must be traceable: every state that alters the picture
 * flows through `paintInputs` (one computed, one watch) or the live
 * scroll/resize listeners — a missed input means a stale bitmap.
 * Theme, dark-mode, UI-scale and font flips land on the
 * documentElement's class/style, watched by a MutationObserver that
 * invalidates the resolved-color caches and schedules a redraw.
 *
 * Colors come from a hidden probe element carrying the exact classes
 * and color-mix recipes the DOM body paints — computed styles hand
 * back the browser's own resolution (oklch, oklab mixing, alpha
 * variants), so the bitmap matches the stylesheet by construction.
 *
 * Layer order mirrors the DOM stack: backdrop, row bands, changed
 * fills, the pane's opaque frozen backgrounds, then the shadow-stack
 * tints (selection/fill/ghost) and separators OVER those backgrounds
 * — the DOM paints box-shadows above the cell's own background —
 * then text (the focused cell's glyphs belong to the DOM editor;
 * checkbox and icon cells ride the DOM overlay layer), the pane-edge
 * shadow, and the reveal flash.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useSettingsStore } from '@/stores/settings'
import { binaryLabel, cellDisplay, cellMarks, isBinaryValue, isNull } from '@/lib/cellDisplay'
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
  /** The content's scroll width — row bands and separators span the
   *  content, not the viewport (a narrow table must not stripe past
   *  its last column). */
  contentWidth: number
  focusedCell: { row: number; column: number } | null
  /** The machine's row tones and column marks — the same projection
   *  the DOM body reads. Its identity changes whenever a paint input
   *  (hover, focus, selection, the ghost column's name) moves. */
  decorations: BodyDecorations
  /** The fill draft's text override — the machine query the DOM
   *  cells route their value through. */
  previewText: (row: number, index: number, value: unknown) => unknown
  /** The edit draft's current text — a paint-input witness only: the
   *  fill preview resolves through `previewText`, which reads the
   *  draft, so its per-keystroke changes must schedule a repaint. */
  fillDraft: string
  /** Column-kind probes the canvas shares with the DOM body: either
   *  kind skips the bitmap's text (the overlay layer paints them). */
  isCheckboxCell: (row: number, column: number) => boolean
  isIconCell: (row: number, column: number) => boolean
  /** The selection box's ownership per zone: while a box element paints
   *  a contiguous range, its cells skip the per-cell tint — the same
   *  gate cellShadow applies in the DOM. */
  boxPaintsPane: boolean
  boxPaintsScrolled: boolean
  /** The pane-edge shadow draws only while the grid can scroll. */
  paneScrolls: boolean
  /** The floating column during a header drag: its name and its
   *  floating left (grab base + live ghost dx) in content coordinates. */
  ghost: { name: string; left: number } | null
  /** The reveal flashes (row breathe, column arrival): -1 / '' when
   *  quiet; the canvas runs the 900 ms keyframe itself. */
  flashedRow: number
  flashedColumn: string
  changedCells?: CellSet
}>()

const settings = useSettingsStore()
const canvasEl = ref<HTMLCanvasElement | null>(null)
const probeEl = ref<HTMLElement | null>(null)

// --- theme inputs -------------------------------------------------------

/** Bumped whenever the documentElement's class or style flips (dark
 *  mode, theme packs, UI scale, font stacks, grid-line strength) —
 *  the palette rebuilds and the bitmap repaints. */
const themeEpoch = ref(0)
let themeObserver: MutationObserver | null = null
let dprMedia: MediaQueryList | null = null

const onThemeFlip = (): void => {
  mixCache.clear()
  fitCache.clear()
  paletteCache = null
  themeEpoch.value++
  schedule()
}

const onDprFlip = (): void => {
  armDpr()
  schedule()
}

function armDpr(): void {
  dprMedia?.removeEventListener('change', onDprFlip)
  dprMedia = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
  dprMedia.addEventListener('change', onDprFlip)
}

onMounted(() => {
  themeObserver = new MutationObserver(onThemeFlip)
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'style'],
  })
  armDpr()
})

// --- palette ------------------------------------------------------------

interface Palette {
  backdrop: string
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
  /** The cellShadow stack's tints and lines (DOM constants, resolved). */
  selectionTint: string
  pendingTint: string
  ghostTint: string
  boundary: string
  paneEdge: string
  flashPeak: string
  /** Frozen cells: the opaque single-mix recipes of frozenCellBg. */
  frozen: {
    base: string
    zebra: string
    deleted: string
    focused: string
    hovered: string
  }
}

let paletteCache: Palette | null = null

/** Recipe strings resolve to their computed value once each. The
 *  cache clears with the palette: the same recipe resolves
 *  differently under another theme, so a stale entry would outlive
 *  the flip. */
const mixCache = new Map<string, string>()

function resolveColor(recipe: string): string {
  const cached = mixCache.get(recipe)
  if (cached) return cached
  const probe = probeEl.value
  if (!probe) throw Error('palette probe missing')
  probe.style.backgroundColor = recipe
  const resolved = getComputedStyle(probe).backgroundColor
  mixCache.set(recipe, resolved)
  return resolved
}

/** Foreground tokens resolve through the `color` property the same
 *  way the background recipes go through backgroundColor. */
function resolveForegroundColor(recipe: string): string {
  const probe = probeEl.value
  if (!probe) throw Error('palette probe missing')
  probe.style.color = recipe
  return getComputedStyle(probe).color
}

function palette(): Palette {
  if (paletteCache) return paletteCache
  const probe = probeEl.value
  if (!probe) throw Error('palette probe missing')
  const fontStyle = getComputedStyle(probe.querySelector<HTMLElement>('[data-pal="font"]')!)
  mixCache.clear()
  fitCache.clear()
  // Text tokens live on `color`, the line tokens on their border side;
  // everything else is a background.
  const read = (
    name: string,
    property: 'backgroundColor' | 'color' | 'borderBottomColor' | 'borderLeftColor' = 'backgroundColor',
  ): string =>
    getComputedStyle(probe.querySelector<HTMLElement>(`[data-pal="${name}"]`)!)[property]
  const stack = (base: string, token: string, part: number): string =>
    resolveColor(`color-mix(in oklab, ${token} ${part}%, ${base})`)
  const value: Palette = {
    // The grid root paints bg-card; the backdrop must match it, not
    // the app shell's --background.
    backdrop: read('backdrop'),
    foreground: read('foreground', 'color'),
    nullForeground: read('nullForeground', 'color'),
    fkForeground: resolveForegroundColor('var(--primary)'),
    rowLine: read('rowLine', 'borderBottomColor'),
    columnLine: read('columnLine', 'borderLeftColor'),
    font: fontStyle.fontFamily,
    fontSize: Number.parseFloat(fontStyle.fontSize),
    tone: {
      deleted: read('deleted'),
      moved: read('moved'),
      focused: resolveColor('color-mix(in oklab, var(--primary) 10%, transparent)'),
      hovered: read('hovered'),
    },
    zebra: read('zebra'),
    changed: read('changed'),
    selectionTint: stack('transparent', 'var(--primary)', 10),
    pendingTint: stack('transparent', 'var(--primary)', 7),
    ghostTint: stack('transparent', 'var(--primary)', 5),
    boundary: stack('transparent', 'var(--primary)', 100),
    paneEdge: stack('transparent', 'var(--foreground)', 30),
    flashPeak: resolveColor('color-mix(in oklab, var(--primary) 24%, var(--card))'),
    frozen: {
      base: resolveColor('var(--card)'),
      zebra: stack('var(--card)', 'var(--muted)', 30),
      deleted: stack('var(--card)', 'var(--error)', 15),
      focused: stack('var(--card)', 'var(--primary)', 10),
      hovered: stack('var(--card)', 'var(--muted)', 40),
    },
  }
  paletteCache = value
  return value
}

/** A frozen cell's opaque background — frozenCellBg's decision tree.
 *  The fill-pending and changed stacks compose over whichever base
 *  the tone picked, so those combinations resolve on demand; the
 *  browser accepts a computed value nested inside color-mix. */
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

// --- paint inputs -------------------------------------------------------

/** Every state that alters the picture, one reference-compared list.
 *  A new paint input joins here or the bitmap goes stale — the same
 *  contract the DOM body's own reactivity follows. */
const paintInputs = computed(() => [
  props.rows,
  props.gridCells,
  props.virtualRows,
  props.focusedCell,
  props.decorations,
  props.changedCells,
  props.ghost,
  props.fillDraft,
  props.contentWidth,
  settings.nullStyle,
  settings.rowStripe,
  themeEpoch.value,
])
watch(paintInputs, schedule)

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
const ELLIPSIS = '…'

/** The DOM truncate contract: cut to fit and close with an ellipsis.
 *  Overflow re-measures per candidate length — cached per (text,
 *  width) until the next palette rebuild changes the font. */
const fitCache = new Map<string, string>()

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  const key = text + '\u0000' + maxWidth
  const cached = fitCache.get(key)
  if (cached) return cached
  let keep = text.length
  const suffix = ctx.measureText(ELLIPSIS).width
  while (keep > 0 && ctx.measureText(text.slice(0, keep)).width + suffix > maxWidth) keep--
  const fitted = text.slice(0, keep) + ELLIPSIS
  if (fitCache.size > 2000) fitCache.clear()
  fitCache.set(key, fitted)
  return fitted
}

/** Display text per row array: the string pipeline runs per cell per
 *  frame, and its garbage was a measured GC spike. The row array's
 *  identity is the invalidation — hosts replace the array on edit —
 *  and the NULL style rides alongside as a second key part. Fill
 *  draft previews bypass the cache: their text moves per keystroke. */
const textCache = new WeakMap<unknown[], { style: string; text: string[] }>()

function displayedText(index: number, view: GridView, pending: boolean): string {
  const row = props.rows[index]
  if (!row || pending) {
    const value = props.previewText(index, view.index, row?.[view.index] ?? null)
    return isBinaryValue(value)
      ? binaryLabel(value)
      : cellMarks(cellDisplay(value, settings.nullStyle))
  }
  let entry = textCache.get(row)
  if (!entry || entry.style !== settings.nullStyle) {
    entry = { style: settings.nullStyle, text: [] }
    textCache.set(row, entry)
  }
  let cached = entry.text[view.index]
  if (cached === undefined) {
    const value = row[view.index] ?? null
    cached = isBinaryValue(value)
      ? binaryLabel(value)
      : cellMarks(cellDisplay(value, settings.nullStyle))
    entry.text[view.index] = cached
  }
  return cached
}

/** The reveal flash's own clock: the 900 ms keyframe runs on rAF
 *  redraws until it elapses. The parent clears the props on its own
 *  timers (the DOM class snap-off) — that flip ends the flash here
 *  through the paintInputs watch. */
const FLASH_MS = 900
let flashUntil = 0
let flashRow = -1
let flashColumn = ''
let flashRaf = 0
const easeOut = (x: number): number => 1 - (1 - x) * (1 - x)

watch([() => props.flashedRow, () => props.flashedColumn], ([row, column]) => {
  flashRow = row
  flashColumn = column
  if (row >= 0 || column) {
    flashUntil = performance.now() + FLASH_MS
    if (!flashRaf) flashStep(performance.now())
  } else {
    flashUntil = 0
  }
})

function flashStep(now: number): void {
  if (now >= flashUntil) {
    flashRaf = 0
    flashUntil = 0
    draw()
    return
  }
  draw()
  flashRaf = requestAnimationFrame(flashStep)
}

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
  ctx.textBaseline = 'middle'
  // Row bands and separators span the content, not the viewport.
  const span = Math.max(0, Math.min(width, props.contentWidth - scrollLeft))

  // The pane's right edge: scrolled columns clip against it exactly as
  // the sticky pane covers them in the DOM.
  let paneRight = 0
  for (const view of props.gridCells) {
    if (view.pinned) paneRight = Math.max(paneRight, view.left + view.width)
  }
  // The ghost column floats at its grab base plus the live drag offset
  // (content coordinates, both zones — the DOM template's own rule).
  const viewX = (view: GridView): number => {
    if (props.ghost && view.column.name === props.ghost.name)
      return props.ghost.left - (view.pinned ? 0 : scrollLeft)
    return view.pinned ? view.left : view.left - scrollLeft
  }
  /** A cell's visible span in bitmap coordinates: scrolled cells clip
   *  against the pane's edge instead of vanishing under it — a column
   *  straddling the edge still paints its exposed sliver. */
  const visibleSpan = (view: GridView): { left: number; width: number } => {
    const x = viewX(view)
    if (view.pinned) return { left: x, width: view.width }
    const left = Math.max(x, paneRight)
    return { left, width: x + view.width - left }
  }

  // Layer 1 — backdrop and row bands: the tone, else the zebra stripe.
  // The border sits inside the row box, so the band is one pixel short.
  ctx.fillStyle = pal.backdrop
  ctx.fillRect(0, 0, width, height)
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
    if (fill && span > 0) {
      ctx.fillStyle = fill
      ctx.fillRect(0, y, span, ROW_HEIGHT - 1)
    }
  }

  // Layer 2 — the scrolled cells' changed tint, stacked over the band
  // the same way the cell class stacks over the row's. Under-pane
  // portions are covered by the pane's opaque backgrounds below.
  if (props.changedCells) {
    ctx.fillStyle = pal.changed
    for (const view of props.gridCells) {
      if (view.pinned) continue // frozen cells tint via their own recipe
      const { left, width: vw } = visibleSpan(view)
      if (vw <= 0 || left >= width) continue
      for (const row of props.virtualRows) {
        const y = row.start - scrollTop
        if (y + ROW_HEIGHT <= 0 || y >= height) continue
        if (props.changedCells.get(row.index)?.has(view.index)) {
          ctx.fillRect(left, y, vw, ROW_HEIGHT - 1)
        }
      }
    }
  }

  // Layer 3 — the pane's opaque frozen backgrounds, checkbox and icon
  // cells included (they skip only the text): everything the pane
  // covers must not leak the scrolled content sliding beneath.
  for (const view of props.gridCells) {
    if (!view.pinned) continue
    const x = viewX(view)
    if (x + view.width <= 0 || x >= width) continue
    for (const row of props.virtualRows) {
      const y = row.start - scrollTop
      if (y + ROW_HEIGHT <= 0 || y >= height) continue
      const index = row.index
      const tone = props.decorations.rowTone(index)
      const zebra = !tone && settings.rowStripe && index % 2 === 1
      ctx.fillStyle = frozenBg(
        pal,
        tone,
        zebra,
        props.decorations.isMarked(index, view.index, 'fill-pending'),
        props.changedCells?.get(index)?.has(view.index) ?? false,
      )
      ctx.fillRect(x, y, view.width, ROW_HEIGHT - 1)
    }
  }

  // Layer 4 — the shadow stack's fills and boundary lines, painted
  // above the backgrounds the way the DOM stacks box-shadow over the
  // cell's own: per-cell selection tint where no box element owns the
  // range, the fill draft's tint, the ghost column's tint.
  const painted = (view: GridView): boolean =>
    view.pinned ? !props.boxPaintsPane : !props.boxPaintsScrolled
  const marked = (r: number, c: number): boolean => props.decorations.isMarked(r, c, 'selected')
  for (const view of props.gridCells) {
    const { left, width: vw } = visibleSpan(view)
    if (vw <= 0 || left >= width) continue
    const x = viewX(view)
    for (const row of props.virtualRows) {
      const y = row.start - scrollTop
      if (y + ROW_HEIGHT <= 0 || y >= height) continue
      if (painted(view) && marked(row.index, view.index)) {
        ctx.fillStyle = pal.selectionTint
        ctx.fillRect(left, y, vw, ROW_HEIGHT - 1)
        ctx.fillStyle = pal.boundary
        if (!marked(row.index - 1, view.index)) ctx.fillRect(left, y, vw, 1)
        if (!marked(row.index + 1, view.index)) ctx.fillRect(left, y + ROW_HEIGHT - 2, vw, 1)
        if (!marked(row.index, view.index - 1)) ctx.fillRect(x, y, 1, ROW_HEIGHT - 1)
        if (!marked(row.index, view.index + 1))
          ctx.fillRect(x + view.width - 1, y, 1, ROW_HEIGHT - 1)
      }
      if (props.decorations.isMarked(row.index, view.index, 'fill-pending')) {
        ctx.fillStyle = pal.pendingTint
        ctx.fillRect(left, y, vw, ROW_HEIGHT - 1)
      }
    }
    if (props.ghost && view.column.name === props.ghost.name) {
      ctx.fillStyle = pal.ghostTint
      ctx.fillRect(left, 0, vw, height)
    }
  }

  // Layer 5 — separators: every row's bottom line and every column's
  // left edge but the first (the pane's own internals included — the
  // opaque backgrounds must not erase them).
  ctx.fillStyle = pal.rowLine
  for (const row of props.virtualRows) {
    const y = row.start - scrollTop
    if (y + ROW_HEIGHT <= 0 || y >= height) continue
    if (span > 0) ctx.fillRect(0, y + ROW_HEIGHT - 1, span, 1)
  }
  ctx.fillStyle = pal.columnLine
  for (const view of props.gridCells) {
    if (view.left === 0) continue
    const x = viewX(view) + 0.5
    if (x < paneRight && !view.pinned) continue
    if (x < 0 || x >= width) continue
    ctx.fillRect(x, 0, 1, height)
  }

  // Layer 6 — text. The focused cell's glyphs belong to the DOM editor
  // overlay; checkbox and icon cells ride the DOM overlay layer too —
  // the bitmap skips them all the way the DOM cell does. Scrolled
  // cells clip against the pane and paint their exposed sliver.
  for (const row of props.virtualRows) {
    const y = row.start - scrollTop
    if (y + ROW_HEIGHT <= 0 || y >= height) continue
    const index = row.index
    for (const view of props.gridCells) {
      const cell = props.focusedCell
      if (cell && cell.row === index && cell.column === view.index) continue
      if (props.isCheckboxCell(index, view.index) || props.isIconCell(index, view.index)) continue
      const { left, width: vw } = visibleSpan(view)
      if (vw <= 0 || left >= width) continue

      const value = props.previewText(index, view.index, props.rows[index]?.[view.index] ?? null)
      const text = displayedText(
        index,
        view,
        props.decorations.isMarked(index, view.index, 'fill-pending'),
      )
      if (!text) continue

      const marks = props.decorations.columnMarks(view.index)
      // The DOM's cellClasses rule: binary always reads muted italic;
      // an explicit NULL does only under the italic-gray style.
      const mutedItalic =
        isBinaryValue(value) || (isNull(value) && settings.nullStyle === 'italic-gray')
      ctx.save()
      ctx.beginPath()
      ctx.rect(left, y, vw, ROW_HEIGHT - 1)
      ctx.clip()
      ctx.fillStyle = mutedItalic
        ? pal.nullForeground
        : marks.includes('foreign-key')
          ? pal.fkForeground
          : pal.foreground
      ctx.font = `${mutedItalic ? 'italic ' : ''}${marks.includes('primary-key') ? '600 ' : ''}${pal.fontSize}px ${pal.font}`
      const right = isMagnitudeType(view.column.type)
      ctx.textAlign = right ? 'right' : 'left'
      // Anchor at the cell's full x — the pane clip trims the under-pane
      // glyphs exactly as the DOM's sticky pane covers them.
      const x = viewX(view)
      const textX = right ? x + view.width - CELL_PADDING : x + CELL_PADDING
      const textY = y + ROW_HEIGHT / 2
      const shown = fitText(ctx, text, view.width - CELL_PADDING * 2)
      ctx.fillText(shown, textX, textY)
      if (marks.includes('foreign-key')) {
        // The dashed underline sits on the text baseline, two pixels
        // below it (the DOM's underline-offset-2).
        const labelWidth = ctx.measureText(shown).width
        ctx.strokeStyle = pal.fkForeground
        ctx.lineWidth = 1
        ctx.setLineDash([2, 2])
        ctx.beginPath()
        const from = right ? textX - labelWidth : textX
        const underY = textY + pal.fontSize * 0.35 + 2
        ctx.moveTo(from + 0.5, underY)
        ctx.lineTo(from + labelWidth + 0.5, underY)
        ctx.stroke()
        ctx.setLineDash([])
      }
      ctx.restore()
    }
  }

  // Layer 7 — the pane-edge shadow sits above the scrolled text (the
  // pinned cells' box-shadow floats over the sliding content).
  if (props.paneScrolls && paneRight > 0 && paneRight < width) {
    const gradient = ctx.createLinearGradient(paneRight, 0, paneRight + 4, 0)
    gradient.addColorStop(0, pal.paneEdge)
    gradient.addColorStop(1, 'transparent')
    ctx.fillStyle = gradient
    ctx.fillRect(paneRight, 0, 4, height)
  }

  // Layer 8 — the reveal flash's 900 ms keyframe: rise to the peak
  // over the first quarter, then fall toward transparent on the same
  // per-segment ease-out the CSS keyframes interpolate with.
  if (flashUntil > 0) {
    const elapsed = FLASH_MS - (flashUntil - performance.now())
    const alpha =
      elapsed < FLASH_MS / 4
        ? easeOut(elapsed / (FLASH_MS / 4))
        : 1 - easeOut(Math.min(1, (elapsed - FLASH_MS / 4) / ((FLASH_MS * 3) / 4)))
    if (alpha > 0) {
      ctx.globalAlpha = alpha
      ctx.fillStyle = pal.flashPeak
      if (flashRow >= 0) {
        const y = flashRow * ROW_HEIGHT - scrollTop
        if (y + ROW_HEIGHT > 0 && y < height && span > 0)
          ctx.fillRect(0, y, span, ROW_HEIGHT - 1)
      }
      if (flashColumn) {
        const view = props.gridCells.find((v) => v.column.name === flashColumn)
        if (view) {
          const { left, width: vw } = visibleSpan(view)
          if (vw > 0 && left < width) ctx.fillRect(left, 0, vw, height)
        }
      }
      ctx.globalAlpha = 1
    }
  }
}

// --- wiring -------------------------------------------------------------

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
  if (flashRaf) cancelAnimationFrame(flashRaf)
  if (observed) observed.removeEventListener('scroll', schedule)
  observer?.disconnect()
  themeObserver?.disconnect()
  dprMedia?.removeEventListener('change', onDprFlip)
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
    <div class="bg-card" data-pal="backdrop"></div>
    <div class="text-foreground" data-pal="foreground"></div>
    <div class="text-muted-foreground/60 italic" data-pal="nullForeground"></div>
    <div class="border-b border-(--grid-line)" data-pal="rowLine"></div>
    <div class="border-l border-border/25" data-pal="columnLine"></div>
    <span class="font-mono text-data" data-pal="font">0</span>
    <div class="bg-error/12" data-pal="deleted"></div>
    <div class="bg-muted/50" data-pal="moved"></div>
    <div class="bg-muted/40" data-pal="hovered"></div>
    <div class="bg-muted/30" data-pal="zebra"></div>
    <div class="bg-success/12" data-pal="changed"></div>
  </div>
</template>
