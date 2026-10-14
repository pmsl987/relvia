<script setup lang="ts">
/**
 * The ER canvas: shown tables as column cards, edges = declared FKs ∪
 * manual relations. ComfyUI-style smooth bezier curves connecting the
 * nearest sides of each card (dual left/right ports per column, smart
 * selection by node position). Drag nodes freely; positions persist.
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Graph } from '@antv/x6'
import { register } from '@antv/x6-vue-shape'
import ErTableNode from './ErTableNode.vue'
import { erColumnData, erExpandedTables, erHoveredRelations, visibleColumnsOf } from './erNodeData'
import { useErAuthoring } from './erAuthoring'
import { computeTopologicalLayout } from './erLayout'
import { sideCardinality, type DeclaredFK, type MetaTable, type Relation } from './relationTypes'

const props = defineProps<{
  tables: MetaTable[]
  relations: Relation[]
  declaredFks: Record<string, DeclaredFK[]>
  fkColumnsByTable: Record<string, string[]>
  savedPositions?: Record<string, { x: number; y: number }> | null
}>()

const emit = defineEmits<{
  connect: [edge: { from_table: string; from_column: string; to_table: string; to_column: string }]
  positionsChanged: [positions: Record<string, { x: number; y: number }>]
  deleteRelation: [id: string]
}>()

const { cancel: cancelAuthoring } = useErAuthoring()

/** Selected manual edge (FK edges are read-only, clicking them deselects). */
const selectedEdgeId = ref<string | null>(null)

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
  /** Graph edge id: the relation id, or an fk:-prefixed key for FK edges. */
  id: string
  from_table: string
  from_column: string
  to_table: string
  to_column: string
  kind: 'manual' | 'fk'
  label: string
}

const isManualEdge = (id: string): boolean => !id.startsWith('fk:')

function tokenColor(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

/**
 * Per-side cardinality markers for the edge labels. FK edges (empty label)
 * are implicitly N:1.
 */
function cardinalityOf(label: string): [string, string] {
  if (label === '') return ['N', '1']
  return [sideCardinality(label as Relation['type'], 'from'), sideCardinality(label as Relation['type'], 'to')]
}

function collectEdges(): ErEdge[] {
  const shown = new Set(props.tables.map((table) => table.name))
  const edges: ErEdge[] = []
  for (const relation of props.relations) {
    if (shown.has(relation.from_table) && shown.has(relation.to_table)) {
      edges.push({
        id: relation.id,
        from_table: relation.from_table,
        from_column: relation.from_column,
        to_table: relation.to_table,
        to_column: relation.to_column,
        kind: 'manual',
        label: relation.type,
      })
    }
  }
  for (const [tableKey, fks] of Object.entries(props.declaredFks)) {
    const tableName = tableKey.split('.')[1]
    if (!shown.has(tableName)) continue
    for (const fk of fks) {
      if (!shown.has(fk.to_table)) continue
      edges.push({
        id: `fk:${tableName}.${fk.from_column}->${fk.to_table}.${fk.to_column}`,
        from_table: tableName,
        from_column: fk.from_column,
        to_table: fk.to_table,
        to_column: fk.to_column,
        kind: 'fk',
        label: '',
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

function portsSignatureOf(visible: { name: string }[], isExpanded: boolean): string {
  return JSON.stringify([visible.map((column) => column.name), isExpanded])
}

/**
 * Sync edges with the desired set, tracked by id: update in place, add
 * missing, remove stale. Never a bulk destroy — X6's deferred view
 * rendering leaves orphan paths behind when edges are removed and
 * re-created in bulk (the ghost-line bug).
 */
function renderEdges(): void {
  if (!graph) return

  // Sync the reactive store so vue-shape node components update their
  // column highlights (X6 setData is not Vue-reactive).
  const tablesWithData = new Set(Object.keys(props.fkColumnsByTable))
  for (const [table, columns] of Object.entries(props.fkColumnsByTable)) {
    erColumnData[table] = [...columns]
  }
  for (const table of Object.keys(erColumnData)) {
    if (!tablesWithData.has(table)) delete erColumnData[table]
  }

  graph.batchUpdate(() => {
    // Node sizes always; ports only when the visible column set changed.
    for (const node of graph!.getNodes()) {
      const tableName = node.id as string
      const table = props.tables.find((t) => t.name === tableName)
      if (!table) continue
      const connected = erColumnData[tableName] ?? []
      const isExpanded = erExpandedTables.has(tableName)
      const visible = visibleColumnsOf(table, connected, isExpanded)
      node.resize(NODE_WIDTH, nodeHeight(visible.length, visible.length < table.columns.length || isExpanded))

      const signature = portsSignatureOf(visible, isExpanded)
      if (portsSignature.get(tableName) === signature) continue
      portsSignature.set(tableName, signature)
      // Rebuild ports so edge anchors follow re-ordered columns; the
      // setSource pass below re-resolves every edge onto them.
      updateNodePorts(node as unknown as { id: string; removePort: (id: string) => void; addPort: (p: unknown) => void }, table, visible)
    }

    const desired = collectEdges()
    const desiredIds = new Set(desired.map((edge) => edge.id))
    for (const edge of graph!.getEdges()) {
      if (!desiredIds.has(edge.id as string)) edge.remove()
    }
    const existing = new Map(graph!.getEdges().map((edge) => [edge.id as string, edge]))

    const manualColor = tokenColor('--primary', '#2563eb')
    const mutedColor = tokenColor('--muted-foreground', '#64748b')

    for (const edge of desired) {
      const edgeColor = edge.kind === 'manual' ? manualColor : mutedColor
      const [sourceCard, targetCard] = cardinalityOf(edge.label)
      const source = {
        cell: edge.from_table,
        port: portFacing(edge.from_table, edge.from_column, edge.to_table, true),
      }
      const target = {
        cell: edge.to_table,
        port: portFacing(edge.to_table, edge.to_column, edge.from_table, false),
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
            cursor: 'pointer',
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

/** Build dual-side ports for the VISIBLE columns, at their display row centers. */
function buildPorts(
  table: MetaTable,
  visible: { name: string }[],
) {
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
    items: visible.flatMap((columnMeta, displayIndex) => {
      const y = CARD_BORDER_WIDTH + HEADER_HEIGHT + displayIndex * ROW_HEIGHT + ROW_CENTER
      return [
        { id: `${table.name}.${columnMeta.name}@L`, group: 'left', args: { x: 10, y } },
        { id: `${table.name}.${columnMeta.name}@R`, group: 'right', args: { x: NODE_WIDTH - 10, y } },
      ]
    }),
  }
}

/** Rebuild a node's ports to match the current visible column positions. */
function updateNodePorts(
  node: { id: string; removePort: (id: string) => void; addPort: (port: unknown) => void },
  table: MetaTable,
  visible: { name: string }[],
): void {
  // Remove all existing ports, then re-add at current positions.
  for (const port of nodePortsOf(node.id)) {
    node.removePort(port)
  }
  const ports = buildPorts(table, visible)
  for (const item of ports.items) {
    node.addPort({ ...item, group: item.group })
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
  const shownNames = new Set(props.tables.map((table) => table.name))

  for (const node of graph.getNodes()) {
    nodePositions.set(node.id as string, node.getPosition())
    if (!shownNames.has(node.id as string)) {
      portsSignature.delete(node.id as string)
      node.remove()
    }
  }

  const existing = new Map(graph.getNodes().map((node) => [node.id as string, node]))

  // Topological positions: computed once per render, used as fallback for
  // new nodes without saved positions. Priority: saved > topological > grid.
  const topological = computeTopologicalLayout(props.tables, collectEdges())

  props.tables.forEach((table, index) => {
    const connected = erColumnData[table.name] ?? []
    const isExpanded = erExpandedTables.has(table.name)
    const visible = visibleColumnsOf(table, connected, isExpanded)
    const hasMore = visible.length < table.columns.length || isExpanded
    const height = nodeHeight(visible.length, hasMore)

    const node = existing.get(table.name)
    if (node) {
      node.setData({ ...table, fkColumns: connected })
      node.resize(NODE_WIDTH, height)
      return
    }
    const saved = nodePositions.get(table.name)
    const topo = topological.get(table.name)
    const gridCols = props.tables.length > 20 ? 8 : 3
    const gridColumn = index % gridCols
    const gridRow = Math.floor(index / gridCols)
    graph!.addNode({
      shape: 'kingfisher-er-table',
      id: table.name,
      x: saved?.x ?? topo?.x ?? 20 + gridColumn * 220,
      y: saved?.y ?? topo?.y ?? 20 + gridRow * 280,
      width: NODE_WIDTH,
      height,
      zIndex: 10,
      data: { ...table, fkColumns: connected },
      ports: buildPorts(table, visible),
    })
    portsSignature.set(table.name, portsSignatureOf(visible, isExpanded))
  })
}

function render(): void {
  renderNodes()
  renderEdges()
}

function portTarget(endpoint: unknown) {
  const portId = (endpoint as { port?: unknown }).port
  const id = typeof portId === 'string' ? portId : (portId as { id?: string } | null)?.id
  if (!id) return null
  // Strip the @L/@R suffix for the table.column identity.
  const clean = id.replace(/@[LR]$/, '')
  const [table, column] = clean.split('.')
  return table && column ? { table, column } : null
}

let themeObserver: MutationObserver | null = null

// Re-route edges when nodes are dragged (port side may need to flip);
// also emit positions for debounced persistence.
function onNodeMoved(): void {
  rerouteEdges()
  const positions: Record<string, { x: number; y: number }> = {}
  for (const node of graph?.getNodes() ?? []) {
    const position = node.getPosition()
    positions[node.id as string] = { x: position.x, y: position.y }
  }
  emit('positionsChanged', positions)
}

/** Re-select each edge's facing port in place — never remove/re-add,
 *  X6 can leave ghost paths behind when edges are removed right after a
 *  node drag. */
function rerouteEdges(): void {
  for (const edge of graph?.getEdges() ?? []) {
    const source = portTarget(edge.getSource())
    const target = portTarget(edge.getTarget())
    if (!source || !target) continue
    edge.setSource({ cell: source.table, port: portFacing(source.table, source.column, target.table, true) })
    edge.setTarget({ cell: target.table, port: portFacing(target.table, target.column, source.table, false) })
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
    panning: { enabled: true },
  })

  graph.on('edge:connected', (payload) => {
    const newEdge = payload.edge
    const source = portTarget(newEdge.getSource())
    const target = portTarget(newEdge.getTarget())
    newEdge.remove()
    if (source && target) {
      emit('connect', {
        from_table: source.table,
        from_column: source.column,
        to_table: target.table,
        to_column: target.column,
      })
    }
  })

  // Re-route edges when a node settles after dragging (port side flips).
  graph.on('node:moved', onNodeMoved)

  // Click an edge to select it (manual edges only — FKs are read-only);
  // clicking the blank cancels authoring and clears the selection.
  graph.on('edge:click', ({ edge }) => {
    selectedEdgeId.value = isManualEdge(edge.id as string) ? (edge.id as string) : null
    applyEdgeStyles()
  })
  graph.on('blank:click', () => {
    selectedEdgeId.value = null
    cancelAuthoring()
    applyEdgeStyles()
  })

  // Delete removes the selected relation; Esc clears the selection.
  document.addEventListener('keydown', onKeydown)

  render()

  themeObserver = new MutationObserver(render)
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
})

watch(
  () => [props.relations, props.declaredFks],
  renderEdges,
  { deep: true },
)

watch(
  () => [props.tables, props.fkColumnsByTable],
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
  document.removeEventListener('keydown', onKeydown)
  themeObserver?.disconnect()
  graph?.dispose()
})
</script>

<template>
  <div ref="container" class="h-full w-full bg-background" />
</template>
