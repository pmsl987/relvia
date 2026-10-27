<script setup lang="ts">
/**
 * The ER canvas: shown tables as column cards, edges = declared FKs ∪
 * manual relations. ComfyUI-style smooth bezier curves connecting the
 * nearest sides of each card (dual left/right ports per column, smart
 * selection by node position). Drag nodes freely; positions persist.
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Graph } from '@antv/x6'
import { register } from '@antv/x6-vue-shape'
import { EyeOff, Network, Plus, Trash2 } from 'lucide-vue-next'
import ErTableNode from './ErTableNode.vue'
import { erExpandedTables, erHoveredRelations, useErCardState, visibleColumnsOf } from './erNodeData'
import { useErAuthoring } from './erAuthoring'
import { computeTopologicalLayout } from './erLayout'
import {
  lookupEndpointRefs,
  relationEndpoints,
  tableRefKey,
  type LookupEdge,
  type MetaTable,
  type Relation,
  type TableRef,
} from './relationTypes'

const props = defineProps<{
  tables: MetaTable[]
  relations: Relation[]
  /** Declared FK edges — dashed, read-only. */
  fkEdges: LookupEdge[]
  savedPositions?: Record<string, { x: number; y: number }> | null
}>()

const emit = defineEmits<{
  connect: [edge: { from: TableRef & { column: string }; to: TableRef & { column: string } }]
  positionsChanged: [positions: Record<string, { x: number; y: number }>]
  deleteRelation: [id: string]
  hideTable: [key: string]
  addTables: [refs: TableRef[]]
  pinColumns: [items: { ref: TableRef; columns: string[] }[]]
}>()

const { cancel: cancelAuthoring } = useErAuthoring()
const { t } = useI18n()
const { connectedColumnsByKey, pinnedColumnsByKey } = useErCardState()

/** Composite node identity for every table on the canvas. */
const keyOf = (table: MetaTable): string => tableRefKey(table)

/** Resolve a node key back to its table (cards are always loaded). */
function tableByKey(key: string): MetaTable | undefined {
  return props.tables.find((table) => keyOf(table) === key)
}

/** Endpoint refs of every relation, indexed by node key — expansion
 *  resolves neighbors that are not on the canvas yet. */
function endpointRefs(): Map<string, TableRef> {
  const map = new Map<string, TableRef>()
  for (const relation of props.relations) {
    for (const endpoint of relationEndpoints(relation)) {
      map.set(tableRefKey(endpoint), endpoint)
    }
  }
  return map
}

/** Selected manual edge (FK edges are read-only, clicking them deselects). */
const selectedEdgeId = ref<string | null>(null)

/** Context menu for canvas targets (cards, manual edges), fixed at the
 *  click point and closed by its backdrop. For cards it also carries the
 *  relation-driven expansion candidates (not-yet-shown related tables). */
interface ContextMenu {
  kind: 'table' | 'edge'
  target: string
  x: number
  y: number
  direct: string[]
  whole: string[]
}
const contextMenu = ref<ContextMenu | null>(null)

/** Adjacency over the canvas relations: direct neighbors, or the whole
 *  connected component (BFS), minus what is already on the canvas. */
function relatedTables(key: string, whole: boolean): string[] {
  const adjacency = new Map<string, string[]>()
  const link = (from: string, to: string) => {
    const list = adjacency.get(from)
    if (list) list.push(to)
    else adjacency.set(from, [to])
  }
  for (const relation of props.relations) {
    const [from, to] = relationEndpoints(relation)
    link(tableRefKey(from), tableRefKey(to))
    link(tableRefKey(to), tableRefKey(from))
  }
  const shown = new Set(props.tables.map((table) => keyOf(table)))
  const collect = (keys: string[]): string[] =>
    [...new Set(keys)].filter((candidate) => !shown.has(candidate))

  if (!whole) return collect(adjacency.get(key) ?? [])
  const visited = new Set([key])
  const queue = [key]
  while (queue.length > 0) {
    const current = queue.shift()!
    for (const next of adjacency.get(current) ?? []) {
      if (!visited.has(next)) {
        visited.add(next)
        queue.push(next)
      }
    }
  }
  return collect([...visited])
}

function openCardMenu(key: string, event: { clientX: number; clientY: number }): void {
  contextMenu.value = {
    kind: 'table',
    target: key,
    x: event.clientX,
    y: event.clientY,
    direct: relatedTables(key, false),
    whole: relatedTables(key, true),
  }
}

function hideFromCanvas(): void {
  if (contextMenu.value?.kind !== 'table') return
  emit('hideTable', contextMenu.value.target)
  contextMenu.value = null
}

/** Relation-driven expansion: add related tables around the source card,
 *  then zoom to fit the grown graph. */
function addRelated(whole: boolean): void {
  if (contextMenu.value?.kind !== 'table') return
  const key = contextMenu.value.target
  const keys = whole ? contextMenu.value.whole : contextMenu.value.direct
  contextMenu.value = null
  if (keys.length === 0) return
  const refs = endpointRefs()
  const additions = keys
    .map((candidate) => refs.get(candidate))
    .filter((ref): ref is TableRef => ref !== undefined)
  if (additions.length === 0) return

  // Grid placement to the right of the source card.
  const source = graph?.getCellById(key) as unknown as { position: () => { x: number; y: number } } | null
  const base = source?.position() ?? { x: 40, y: 40 }
  keys.forEach((candidate, index) => {
    nodePositions.set(candidate, {
      x: base.x + 240 + Math.floor(index / 5) * 220,
      y: base.y + (index % 5) * 160,
    })
  })
  emitPositions()
  emit('addTables', additions)
}

function removeEdgeFromMenu(): void {
  if (contextMenu.value?.kind !== 'edge') return
  emit('deleteRelation', contextMenu.value.target)
  contextMenu.value = null
}

/** Zoom so every shown card fits the viewport (cap at 1:1); an empty
 *  canvas just resets the viewport (X6 scales from a degenerate bbox
 *  otherwise). */
function zoomToFit(): void {
  if (!graph) return
  if (graph.getCellCount() === 0) {
    graph.zoomTo(1)
    graph.centerContent()
    return
  }
  graph.zoomToFit({ maxScale: 1, padding: 48 })
}

/** Pin a dropped/expanded table to a canvas position; existing nodes
 *  move immediately (drag-to-reposition), new ones read it at creation.
 *  Every placement persists — only canvas drags used to reach the
 *  debounced save, so drops were lost on reload. */
function placeTableAt(key: string, position: { x: number; y: number }): void {
  nodePositions.set(key, position)
  const node = graph?.getCellById(key) as unknown as
    | { setPosition: (p: { x: number; y: number }, options?: unknown) => void }
    | null
  node?.setPosition(position)
  emitPositions()
}

defineExpose({ zoomToFit, placeTableAt })

// ---- drag-drop from the schema tree ----

const TABLE_DRAG_MIME = 'application/x-kingfisher-table'
const COLUMN_DRAG_MIME = 'application/x-kingfisher-column'

const dragDepth = ref(0)

/** Canvas drops accept whole tables and single columns (pin onto
 *  the working set). */
function isCanvasDrag(event: DragEvent): boolean {
  const types = event.dataTransfer?.types
  return !!types?.includes(TABLE_DRAG_MIME) || !!types?.includes(COLUMN_DRAG_MIME)
}

function onDragEnter(event: DragEvent): void {
  if (!isCanvasDrag(event)) return
  dragDepth.value++
  syncDragCursor()
}

function onDragLeave(): void {
  dragDepth.value = Math.max(0, dragDepth.value - 1)
  syncDragCursor()
}

/** Visible drag affordance: a copy cursor while a drop is possible (the
 *  app-shell cursor flip is locked meanwhile — see App.vue). */
function syncDragCursor(): void {
  if (dragDepth.value > 0) {
    document.body.dataset.cursorLock = 'drag'
    document.body.style.cursor = 'copy'
  } else {
    delete document.body.dataset.cursorLock
    document.body.style.cursor = ''
  }
}

function onDragOver(event: DragEvent): void {
  if (!isCanvasDrag(event)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

function onDrop(event: DragEvent): void {
  dragDepth.value = 0
  syncDragCursor()
  if (!graph) return
  const data = event.dataTransfer
  if (!data) return
  try {
    const tableRaw = data.getData(TABLE_DRAG_MIME)
    if (tableRaw) {
      event.preventDefault()
      const payload = JSON.parse(tableRaw) as TableRef
      const local = graph.clientToLocal({ x: event.clientX, y: event.clientY })
      placeTableAt(tableRefKey(payload), { x: local.x - NODE_WIDTH / 2, y: local.y - 30 })
      emit('addTables', [payload])
      return
    }
    const columnRaw = data.getData(COLUMN_DRAG_MIME)
    if (columnRaw) {
      event.preventDefault()
      const payload = JSON.parse(columnRaw) as TableRef & { column: string }
      const { column, ...ref } = payload
      const local = graph.clientToLocal({ x: event.clientX, y: event.clientY })
      placeTableAt(tableRefKey(ref), { x: local.x - NODE_WIDTH / 2, y: local.y - 30 })
      emit('pinColumns', [{ ref, columns: [column] }])
    }
  } catch {
    // Foreign payload — ignore.
  }
}

register({
  shape: 'kingfisher-er-table',
  component: ErTableNode,
  width: 192,
  height: 100,
})

const NODE_WIDTH = 192

// Pixel-exact card geometry — ErTableNode's CSS must match (border-box):
// h-7 header with border-b = 28, h-[19px] rows, h-[14px] collapse row,
// 1px card border all around. Port anchors and node heights derive from
// these; any CSS change there must be mirrored here.
const HEADER_HEIGHT = 28
const ROW_HEIGHT = 19
const COLLAPSE_ROW_HEIGHT = 14
const CARD_BORDER_WIDTH = 1
const ROW_CENTER = ROW_HEIGHT / 2

/** Exact node height for the visible column count. */
function nodeHeight(visibleCount: number, hasMore: boolean): number {
  return (
    CARD_BORDER_WIDTH * 2 +
    HEADER_HEIGHT +
    Math.max(1, visibleCount) * ROW_HEIGHT +
    (hasMore ? COLLAPSE_ROW_HEIGHT : 0)
  )
}

const container = ref<HTMLElement | null>(null)
let graph: Graph | null = null

// Positions from the saved layout (persistent) override in-memory defaults.
const nodePositions = new Map<string, { x: number; y: number }>()

// Saved positions arrive asynchronously (loadLayout in RelationsView):
// watch and apply, re-rendering nodes to their persisted locations.
watch(
  () => props.savedPositions,
  (positions) => {
    if (!positions) return
    for (const [table, position] of Object.entries(positions)) {
      nodePositions.set(table, position)
      // Move existing graph nodes to their saved positions.
      const node = graph?.getCellById(table) as unknown as { setPosition: (p: { x: number; y: number }) => void } | null
      node?.setPosition(position)
    }
    if (graph) renderEdges()
  },
  { immediate: true },
)

interface ErEdge {
  /** Graph edge id: the relation id, or fk:-prefixed for FK edges. */
  id: string
  fromKey: string
  fromColumn: string
  fromCard: '1' | 'N'
  toKey: string
  toColumn: string
  toCard: '1' | 'N'
  kind: 'manual' | 'fk'
}

const isManualEdge = (id: string): boolean => !id.startsWith('fk:')

function tokenColor(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

function relationEndpointKeys(relation: Relation): [string, string] {
  const [from, to] = relationEndpoints(relation)
  return [tableRefKey(from), tableRefKey(to)]
}

function collectEdges(): ErEdge[] {
  const shown = new Set(props.tables.map((table) => keyOf(table)))
  const edges: ErEdge[] = []
  for (const relation of props.relations) {
    const [fromKey, toKey] = relationEndpointKeys(relation)
    if (shown.has(fromKey) && shown.has(toKey)) {
      edges.push({
        id: relation.id,
        fromKey,
        fromColumn: relation.from_column,
        fromCard: relation.from_card,
        toKey,
        toColumn: relation.to_column,
        toCard: relation.to_card,
        kind: 'manual',
      })
    }
  }
  for (const edge of props.fkEdges) {
    const [from, to] = lookupEndpointRefs(edge)
    const fromKey = tableRefKey(from)
    const toKey = tableRefKey(to)
    if (shown.has(fromKey) && shown.has(toKey)) {
      edges.push({
        id: `fk:${edge.from_connection_id}.${edge.from_table}.${edge.from_column}-${edge.to_table}.${edge.to_column}`,
        fromKey,
        fromColumn: edge.from_column,
        fromCard: 'N', // FK side is the many side by construction
        toKey,
        toColumn: edge.to_column,
        toCard: '1',
        kind: 'fk',
      })
    }
  }
  return edges
}

/**
 * Pick the port on the side facing the other node. Each column has two
 * ports (@L at x=0, @R at x=192); the edge exits from the nearest side,
 * giving the ComfyUI "curve flows out of the nearest edge" feel.
 */
function portFacing(
  table: string,
  column: string,
  otherTable: string,
  isSource: boolean,
): string {
  // Self-reference: curve wraps around the card (source=left, target=right).
  if (table === otherTable) {
    return `${table}.${column}@${isSource ? 'L' : 'R'}`
  }
  const thisNode = graph?.getCellById(table)
  const otherNode = graph?.getCellById(otherTable)
  if (!thisNode || !otherNode) return `${table}.${column}@R`
  const thisX = (thisNode as unknown as { position: () => { x: number } }).position().x
  const otherX = (otherNode as unknown as { position: () => { x: number } }).position().x
  const side = thisX <= otherX ? 'R' : 'L'
  return `${table}.${column}@${side}`
}

/** Visible-column signature per node — ports rebuild only when it changes. */
const portsSignature = new Map<string, string>()

function portsSignatureOf(
  visible: { name: string }[],
  isExpanded: boolean,
  hasMore: boolean,
): string {
  // hasMore matters: the anchor pair sits on the footer row, so a metadata
  // refresh that only changes the hidden count must still rebuild.
  return JSON.stringify([visible.map((column) => column.name), isExpanded, hasMore])
}

/**
 * Sync edges with the desired set, tracked by id: update in place, add
 * missing, remove stale. Never a bulk destroy — X6's deferred view
 * rendering leaves orphan paths behind when edges are removed and
 * re-created in bulk (the ghost-line bug).
 */
function renderEdges(): void {
  if (!graph) return

  // Connected columns are store-derived — cards and the canvas read the
  // same computation, no manual mirror to keep in sync.
  const connectedColumns = connectedColumnsByKey.value

  graph.batchUpdate(() => {
    const tablesByNodeKey = new Map(props.tables.map((table) => [keyOf(table), table]))
    // Per-node visible column sets — edge terminals whose column is
    // folded away anchor to the collapse row instead.
    const visibleColumnsByNode = new Map<string, Set<string>>()
    // Node sizes always; ports only when the visible column set changed.
    for (const node of graph!.getNodes()) {
      const nodeKey = node.id as string
      const table = tablesByNodeKey.get(nodeKey)
      if (!table) continue
      const connected = connectedColumns[nodeKey] ?? []
      const pinned = pinnedColumnsByKey.value[nodeKey]?.columns ?? []
      const isExpanded = erExpandedTables.has(nodeKey)
      const visible = visibleColumnsOf(table, connected, pinned, isExpanded)
      const hasMore = visible.length < table.columns.length || isExpanded
      visibleColumnsByNode.set(
        nodeKey,
        new Set(visible.map((column) => column.name)),
      )
      node.resize(NODE_WIDTH, nodeHeight(visible.length, hasMore))

      const signature = portsSignatureOf(visible, isExpanded, hasMore)
      if (portsSignature.get(nodeKey) === signature) continue
      portsSignature.set(nodeKey, signature)
      // Rebuild ports so edge anchors follow re-ordered columns; the
      // setSource pass below re-resolves every edge onto them.
      updateNodePorts(node as unknown as { id: string; removePort: (id: string) => void; addPort: (p: unknown) => void }, nodeKey, visible)
    }

    const desired = collectEdges()
    const desiredIds = new Set(desired.map((edge) => edge.id))
    for (const edge of graph!.getEdges()) {
      if (!desiredIds.has(edge.id as string)) edge.remove()
    }
    const existing = new Map(graph!.getEdges().map((edge) => [edge.id as string, edge]))


    // Column-precise anchor when the column is visible; the collapse-row
    // anchor when it is folded away (edges converge on "+N more").
    const anchorColumnOf = (nodeKey: string, column: string): string => {
      const visible = visibleColumnsByNode.get(nodeKey)
      return visible?.has(column) ? column : COLLAPSE_ANCHOR
    }

    const manualColor = tokenColor('--primary', '#2563eb')
    const mutedColor = tokenColor('--muted-foreground', '#64748b')
    for (const edge of desired) {
      const edgeColor = edge.kind === 'manual' ? manualColor : mutedColor
      const sourceCard = edge.fromCard
      const targetCard = edge.toCard
      const source = {
        cell: edge.fromKey,
        port: portFacing(edge.fromKey, anchorColumnOf(edge.fromKey, edge.fromColumn), edge.toKey, true),
      }
      const target = {
        cell: edge.toKey,
        port: portFacing(edge.toKey, anchorColumnOf(edge.toKey, edge.toColumn), edge.fromKey, false),
      }
      const labels = [
        {
          position: { distance: 0.18 },
          attrs: { text: { text: sourceCard, fontSize: 9, fill: edgeColor } },
        },
        {
          position: { distance: 0.82 },
          attrs: { text: { text: targetCard, fontSize: 9, fill: edgeColor } },
        },
      ]

      const current = existing.get(edge.id)
      if (current) {
        current.setSource(source)
        current.setTarget(target)
        current.setLabels(labels)
        continue
      }
      graph!.addEdge({
        id: edge.id,
        source,
        target,
        attrs: {
          line: {
            stroke: edgeColor,
            strokeWidth: 1.5,
            strokeDasharray: edge.kind === 'fk' ? '4 3' : '',
            cursor: edge.kind === 'manual' ? 'pointer' : 'default',
            // Explicitly kill X6's default arrowheads (undirected edges).
            sourceMarker: { tagName: 'circle', r: 0 },
            targetMarker: { tagName: 'circle', r: 0 },
          },
        },
        labels,
        connector: { name: 'smooth' },
        zIndex: 20,
      })
    }
  })

  // The selected edge may have disappeared.
  if (selectedEdgeId.value && !graph.getCellById(selectedEdgeId.value)) {
    selectedEdgeId.value = null
  }
  applyEdgeStyles()
}

/** In-place emphasis: hovered (via its column row) and selected edges. */
function applyEdgeStyles(): void {
  for (const edge of graph?.getEdges() ?? []) {
    const id = edge.id as string
    const width = selectedEdgeId.value === id ? 3 : erHoveredRelations.has(id) ? 2.5 : 1.5
    edge.attr('line/strokeWidth', width)
  }
}

/** Collapse-row anchor id suffix: edges to hidden columns converge
 *  here while the card is folded (overview mode). */
const COLLAPSE_ANCHOR = '@collapse'

/** Build dual-side ports for the VISIBLE columns at their display row
 *  centers, plus the collapse-row anchor when the footer exists. */
function buildPorts(nodeKey: string, visible: { name: string }[]) {
  return {
    groups: {
      left: {
        position: { name: 'absolute' },
        attrs: { circle: { r: 2, magnet: true, stroke: 'transparent', fill: 'transparent' } },
      },
      right: {
        position: { name: 'absolute' },
        attrs: { circle: { r: 2, magnet: true, stroke: 'transparent', fill: 'transparent' } },
      },
    },
    items: [
      ...visible.flatMap((columnMeta, displayIndex) => {
        const y = CARD_BORDER_WIDTH + HEADER_HEIGHT + displayIndex * ROW_HEIGHT + ROW_CENTER
        return [
          { id: `${nodeKey}.${columnMeta.name}@L`, group: 'left', args: { x: 10, y } },
          { id: `${nodeKey}.${columnMeta.name}@R`, group: 'right', args: { x: NODE_WIDTH - 10, y } },
        ]
      }),
      // Anchor pair, target-only (magnet off — no manual edge starts
      // here). Emitted even without a footer: stale endpoints (columns
      // gone from metadata) still need a landing spot below the last row.
      {
        id: `${nodeKey}.${COLLAPSE_ANCHOR}@L`,
        group: 'left',
        args: { x: 10, y: CARD_BORDER_WIDTH + HEADER_HEIGHT + visible.length * ROW_HEIGHT + COLLAPSE_ROW_HEIGHT / 2 },
        attrs: { circle: { magnet: false } },
      },
      {
        id: `${nodeKey}.${COLLAPSE_ANCHOR}@R`,
        group: 'right',
        args: { x: NODE_WIDTH - 10, y: CARD_BORDER_WIDTH + HEADER_HEIGHT + visible.length * ROW_HEIGHT + COLLAPSE_ROW_HEIGHT / 2 },
        attrs: { circle: { magnet: false } },
      },
    ],
  }
}

/** Rebuild a node's ports to match the current visible column positions. */
function updateNodePorts(
  node: {
    id: string
    removePort: (id: string) => void
    addPort: (port: unknown) => void
    setPortProp?: (id: string, path: string, value: unknown) => void
  },
  nodeKey: string,
  visible: { name: string }[],
): void {
  // Reconcile by port id: deleting a port an edge still references drops
  // that edge's terminal to a coordinate (the ghost-line regression) —
  // so ports are MOVED in place, removed only when truly gone.
  const desired = buildPorts(nodeKey, visible).items
  const desiredById = new Map(desired.map((item) => [item.id, item]))
  for (const port of nodePortsOf(node.id)) {
    if (!desiredById.has(port)) node.removePort(port)
  }
  const existing = new Set(nodePortsOf(node.id))
  for (const item of desired) {
    if (existing.has(item.id)) {
      node.setPortProp?.(item.id, 'args', item.args)
    } else {
      node.addPort({ ...item, group: item.group })
    }
  }
}

/** Get port IDs of a node (helper for updateNodePorts). */
function nodePortsOf(nodeId: string): string[] {
  const node = graph?.getCellById(nodeId) as unknown as { getPorts?: () => { id?: string }[] } | null
  if (!node?.getPorts) return []
  return node.getPorts().map((port) => port.id ?? '')
}

/** Incremental node render: add new, remove stale, update heights + ports in place. */
function renderNodes(): void {
  if (!graph) return
  const shownKeys = new Set(props.tables.map((table) => keyOf(table)))

  graph.batchUpdate(() => {
    for (const node of graph!.getNodes()) {
      nodePositions.set(node.id as string, node.getPosition())
      if (!shownKeys.has(node.id as string)) {
        portsSignature.delete(node.id as string)
        // Detach connected edges before the node: the cascade inside
        // node disposal leaves orphaned edge views (the same ghost
        // class as bulk edge destroy).
        for (const edge of graph!.getConnectedEdges(node)) edge.remove()
        node.remove()
      }
    }
    const unplaced = addOrUpdateNodes()
    // Nodes that landed on the topological/grid fallback may sit outside
    // the viewport — frame them once instead of making the user hunt.
    if (unplaced > 0) requestAnimationFrame(() => zoomToFit())
  })
}

/** Returns how many nodes were created without a placement basis
 *  (no saved/dropped position — topological or grid fallback). */
function addOrUpdateNodes(): number {
  let unplaced = 0
  const existing = new Map(graph!.getNodes().map((node) => [node.id as string, node]))

  // Topological positions: computed once per render, used as fallback for
  // new nodes without saved positions. Priority: saved > topological > grid.
  const topological = computeTopologicalLayout(
    props.tables.map((table) => ({ name: keyOf(table) })),
    collectEdges().map((edge) => ({ from_table: edge.fromKey, to_table: edge.toKey })),
  )

  props.tables.forEach((table, index) => {
    const nodeKey = keyOf(table)
    const connected = connectedColumnsByKey.value[nodeKey] ?? []
    const pinned = pinnedColumnsByKey.value[nodeKey]?.columns ?? []
    const isExpanded = erExpandedTables.has(nodeKey)
    const visible = visibleColumnsOf(table, connected, pinned, isExpanded)
    const hasMore = visible.length < table.columns.length || isExpanded
    const height = nodeHeight(visible.length, hasMore)
    const data = { ...table, fkColumns: connected }

    const node = existing.get(nodeKey)
    if (node) {
      node.setData(data)
      node.resize(NODE_WIDTH, height)
      return
    }
    const saved = nodePositions.get(nodeKey)
    if (!saved) unplaced++
    const topo = topological.get(nodeKey)
    const gridCols = props.tables.length > 20 ? 8 : 3
    const gridColumn = index % gridCols
    const gridRow = Math.floor(index / gridCols)
    graph!.addNode({
      shape: 'kingfisher-er-table',
      id: nodeKey,
      x: saved?.x ?? topo?.x ?? 20 + gridColumn * 220,
      y: saved?.y ?? topo?.y ?? 20 + gridRow * 280,
      width: NODE_WIDTH,
      height,
      zIndex: 10,
      data,
      ports: buildPorts(nodeKey, visible),
    })
    portsSignature.set(nodeKey, portsSignatureOf(visible, isExpanded, hasMore))
  })
  return unplaced
}

function render(): void {
  renderNodes()
  renderEdges()
}

/** Resolve a drag-connected port back to a structured column target. */
function portTarget(endpoint: unknown) {
  const portId = (endpoint as { port?: unknown }).port
  const id = typeof portId === 'string' ? portId : (portId as { id?: string } | null)?.id
  if (!id) return null
  // Strip the @L/@R suffix; the column is the segment after the last dot
  // (node keys contain colons and dots of their own).
  const clean = id.replace(/@[LR]$/, '')
  const dot = clean.lastIndexOf('.')
  if (dot < 0) return null
  const table = tableByKey(clean.slice(0, dot))
  const column = clean.slice(dot + 1)
  if (!table || !column) return null
  return { connectionId: table.connectionId, schema: table.schema, table: table.name, column }
}

let themeObserver: MutationObserver | null = null

/** Snapshot every position: pending placements (drops/expansions for
 *  nodes not yet rendered) overlaid by the graph's live positions. */
function emitPositions(): void {
  const positions: Record<string, { x: number; y: number }> = {}
  for (const [key, position] of nodePositions) positions[key] = position
  for (const node of graph?.getNodes() ?? []) {
    const position = node.getPosition()
    positions[node.id as string] = { x: position.x, y: position.y }
  }
  emit('positionsChanged', positions)
}

// Re-route edges when nodes are dragged (port side may need to flip);
// also persist positions.
function onNodeMoved(): void {
  rerouteEdges()
  emitPositions()
}

/** Re-select each edge's facing port in place — never remove/re-add,
 *  X6 can leave ghost paths behind when edges are removed right after a
 *  node drag. */
/** Parse an edge terminal back into node key + column (port ids are
 *  `${nodeKey}.${column}@L/R`; node keys contain their own dots). A
 *  coordinate-anchored (broken) terminal yields null — the next
 *  reconcile re-anchors it. */
function portEndpointOf(terminal: unknown): { cell: string; column: string } | null {
  const portId = (terminal as { port?: unknown } | null)?.port
  const id = typeof portId === 'string' ? portId : (portId as { id?: string } | null)?.id
  if (!id) return null
  const clean = id.replace(/@[LR]$/, '')
  const dot = clean.lastIndexOf('.')
  if (dot < 0) return null
  return { cell: clean.slice(0, dot), column: clean.slice(dot + 1) }
}

function rerouteEdges(): void {
  for (const edge of graph?.getEdges() ?? []) {
    const source = portEndpointOf(edge.getSource())
    const target = portEndpointOf(edge.getTarget())
    if (!source || !target) continue
    edge.setSource({ cell: source.cell, port: portFacing(source.cell, source.column, target.cell, true) })
    edge.setTarget({ cell: target.cell, port: portFacing(target.cell, target.column, source.cell, false) })
  }
}

onMounted(() => {
  if (!container.value) return
  graph = new Graph({
    container: container.value,
    autoResize: true,
    interacting: { nodeMovable: true, edgeMovable: false },
    grid: { size: 10, visible: true, type: 'dot' },
    connecting: {
      snap: true,
      allowBlank: false,
      allowLoop: false,
      allowMulti: false,
      highlight: true,
      createEdge: () =>
        graph!.createEdge({
          attrs: {
            line: {
              stroke: tokenColor('--primary', '#2563eb'),
              strokeWidth: 1.5,
              strokeDasharray: '5 3',
              sourceMarker: { tagName: 'circle', r: 0 },
              targetMarker: { tagName: 'circle', r: 0 },
            },
          },
          connector: { name: 'smooth' },
        }),
    },
    mousewheel: { enabled: true, modifiers: 'ctrl', factor: 1.1, maxScale: 2, minScale: 0.4 },
    // Pan within the content bounding box (desktop ER-tool convention):
    // the blank beyond the cards is infinite — unrestricted panning was
    // how cards got "lost". The range grows as content grows.
    panning: { enabled: true },
    translating: { restrict: true },
  })

  graph.on('edge:connected', (payload) => {
    const newEdge = payload.edge
    const source = portTarget(newEdge.getSource())
    const target = portTarget(newEdge.getTarget())
    newEdge.remove()
    if (source && target) {
      emit('connect', { from: source, to: target })
    }
  })

  // Re-route edges when a node settles after dragging (port side flips).
  graph.on('node:moved', onNodeMoved)

  // Click an edge to select it; clicking the blank cancels authoring and
  // clears the selection.
  graph.on('edge:click', ({ edge }) => {
    // FK edges are read-only — clicking them clears the selection.
    selectedEdgeId.value = isManualEdge(edge.id as string) ? (edge.id as string) : null
    applyEdgeStyles()
  })
  graph.on('blank:click', () => {
    selectedEdgeId.value = null
    contextMenu.value = null
    cancelAuthoring()
    applyEdgeStyles()
  })

  // Right-click a card for hide-from-canvas and relation-driven
  // expansion, an edge for removal; right-click also selects the edge.
  // Double-clicking the blank zooms to fit (cards far apart are hard to
  // locate otherwise).
  graph.on('node:contextmenu', ({ node, e }) => {
    openCardMenu(node.id as string, e)
  })
  graph.on('edge:contextmenu', ({ edge, e }) => {
    if (!isManualEdge(edge.id as string)) return
    selectedEdgeId.value = edge.id as string
    applyEdgeStyles()
    contextMenu.value = {
      kind: 'edge',
      target: edge.id as string,
      x: e.clientX,
      y: e.clientY,
      direct: [],
      whole: [],
    }
  })
  graph.on('blank:dblclick', zoomToFit)

  // Delete removes the selected relation; Esc clears the selection.
  document.addEventListener('keydown', onKeydown)

  render()

  themeObserver = new MutationObserver(render)
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
})

watch(
  () => [props.relations, props.fkEdges],
  renderEdges,
  { deep: true },
)

// Folding/unfolding a card changes its row layout — resize and re-anchor
// ports immediately (previously nothing re-synced the canvas here, so
// edges kept pointing at rows that no longer existed).
watch(erExpandedTables, render, { deep: true })

// Pinning a column grows its card (row appears → height + port).
watch(pinnedColumnsByKey, render, { deep: true })

watch(
  () => props.tables,
  render,
  { deep: true },
)

// Hovering a column row emphasizes its edges.
watch(erHoveredRelations, applyEdgeStyles)

function onKeydown(event: KeyboardEvent): void {
  if ((event.target as HTMLElement | null)?.closest('input, textarea, select')) return
  if (!selectedEdgeId.value) return
  if (event.key === 'Delete' || event.key === 'Backspace') {
    emit('deleteRelation', selectedEdgeId.value)
    selectedEdgeId.value = null
  } else if (event.key === 'Escape') {
    selectedEdgeId.value = null
    applyEdgeStyles()
  }
}

onBeforeUnmount(() => {
  dragDepth.value = 0
  syncDragCursor()
  document.removeEventListener('keydown', onKeydown)
  themeObserver?.disconnect()
  graph?.dispose()
})
</script>

<template>
  <div
    ref="container"
    class="relative h-full w-full bg-background"
    :class="dragDepth > 0 ? 'outline-2 outline-dashed outline-primary/50 outline-offset-[-2px]' : ''"
    @dragenter="onDragEnter"
    @dragleave="onDragLeave"
    @dragover="onDragOver"
    @drop="onDrop"
  >
    <Teleport to="body">
      <div
        v-if="contextMenu"
        class="fixed inset-0 z-40"
        @click="contextMenu = null"
        @contextmenu.prevent="contextMenu = null"
      />
      <div
        v-if="contextMenu"
        class="fixed z-50 rounded-md border border-border bg-card p-0.5 text-[11px] shadow-2"
        :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
      >
        <template v-if="contextMenu.kind === 'table'">
          <button
            v-if="contextMenu.direct.length > 0"
            class="flex w-full cursor-pointer items-center gap-1.5 whitespace-nowrap rounded px-2 py-1 hover:bg-accent"
            @click="addRelated(false)"
          >
            <Plus class="size-3" />
            {{ t('relations.addRelated', { count: contextMenu.direct.length }) }}
          </button>
          <button
            v-if="contextMenu.whole.length > 0"
            class="flex w-full cursor-pointer items-center gap-1.5 whitespace-nowrap rounded px-2 py-1 hover:bg-accent"
            @click="addRelated(true)"
          >
            <Network class="size-3" />
            {{ t('relations.addConnected', { count: contextMenu.whole.length }) }}
          </button>
          <div
            v-if="contextMenu.direct.length > 0 || contextMenu.whole.length > 0"
            class="my-0.5 border-t border-border/60"
          />
          <button
            class="flex w-full cursor-pointer items-center gap-1.5 whitespace-nowrap rounded px-2 py-1 text-error hover:bg-error/10"
            @click="hideFromCanvas"
          >
            <EyeOff class="size-3" />
            {{ t('relations.hideTable') }}
          </button>
        </template>
        <button
          v-else
          class="flex w-full cursor-pointer items-center gap-1.5 whitespace-nowrap rounded px-2 py-1 text-error hover:bg-error/10"
          @click="removeEdgeFromMenu"
        >
          <Trash2 class="size-3" />
          {{ t('relations.removeEdge') }}
        </button>
      </div>
    </Teleport>
  </div>
</template>
