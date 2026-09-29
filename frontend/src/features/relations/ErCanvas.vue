<script setup lang="ts">
/**
 * The ER canvas: shown tables as column cards, edges = declared FKs ∪
 * manual relations. Two authoring gestures land the same event:
 * click-column → click-column (erAuthoring) and X6's native drag between
 * column ports. Grid auto-layout; pan + Ctrl-wheel zoom built in.
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Graph } from '@antv/x6'
import { register } from '@antv/x6-vue-shape'
import ErTableNode from './ErTableNode.vue'
import type { DeclaredFK, MetaTable, Relation } from './relationTypes'

const props = defineProps<{
  tables: MetaTable[]
  relations: Relation[]
  declaredFks: Record<string, DeclaredFK[]>
  fkColumnsByTable: Record<string, string[]>
}>()

const emit = defineEmits<{
  connect: [edge: { fromTable: string; fromColumn: string; toTable: string; toColumn: string }]
}>()

register({
  shape: 'kingfisher-er-table',
  component: ErTableNode,
  width: 192,
  height: 100,
})

const ROW_HEIGHT = 19
const HEADER_HEIGHT = 30

const container = ref<HTMLElement | null>(null)
let graph: Graph | null = null

interface ErEdge {
  fromTable: string
  fromColumn: string
  toTable: string
  toColumn: string
  kind: 'manual' | 'fk'
  label: string
}

/**
 * Crow's-foot endpoint markers by cardinality: "1" is a small tick
 * perpendicular to the line, "N" a three-pronged fork. SVG path in
 * local arrow coordinates (tip at 0,0, pointing along the line).
 */
function arrowMarker(cardinality: string, side: 'one' | 'many', color: string) {
  const isOne =
    side === 'one' ? cardinality === '1:1' || cardinality === '1:N' : cardinality === '1:1'
  return { d: isOne ? 'M 4 -8 L 4 8' : 'M -12 -8 L 4 0 L -12 8', stroke: color, strokeWidth: 1.2 }
}

/**
 * Resolve a design token to its computed color: CSS variables are not
 * valid inside SVG presentation attributes, so edge styling must read
 * the live value at render time.
 */
function tokenColor(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

function collectEdges(): ErEdge[] {
  const shown = new Set(props.tables.map((table) => table.name))
  const edges: ErEdge[] = []
  for (const relation of props.relations) {
    if (shown.has(relation.fromTable) && shown.has(relation.toTable)) {
      edges.push({
        fromTable: relation.fromTable,
        fromColumn: relation.fromColumn,
        toTable: relation.toTable,
        toColumn: relation.toColumn,
        kind: 'manual',
        label: relation.type,
      })
    }
  }
  for (const [tableKey, fks] of Object.entries(props.declaredFks)) {
    const tableName = tableKey.split('.')[1]
    if (!shown.has(tableName)) continue
    for (const fk of fks) {
      if (!shown.has(fk.toTable)) continue
      edges.push({
        fromTable: tableName,
        fromColumn: fk.fromColumn,
        toTable: fk.toTable,
        toColumn: fk.toColumn,
        kind: 'fk',
        label: '',
      })
    }
  }
  return edges
}

function render(): void {
  if (!graph) return
  graph.removeCells(graph.getCells())

  props.tables.forEach((table, index) => {
    const height = HEADER_HEIGHT + Math.max(1, table.columns.length) * ROW_HEIGHT + 6
    const column = index % 3
    const row = Math.floor(index / 3)
    graph!.addNode({
      shape: 'kingfisher-er-table',
      id: table.name,
      x: 40 + column * 240,
      y: 30 + row * 300,
      width: 192,
      height,
      zIndex: 10,
      data: { ...table, fkColumns: props.fkColumnsByTable[table.name] ?? [] },
      ports: {
        groups: {
          col: {
            position: { name: 'absolute' },
            attrs: { circle: { r: 3, magnet: true, stroke: tokenColor('--border', '#e2e8f0'), fill: '#fff' } },
          },
        },
        items: table.columns.map((columnMeta, columnIndex) => ({
          id: `${table.name}.${columnMeta.name}`,
          group: 'col',
          args: { x: 192, y: HEADER_HEIGHT + columnIndex * ROW_HEIGHT + 9 },
        })),
      },
    })
  })

  const manualColor = tokenColor('--primary', '#2563eb')
  const mutedColor = tokenColor('--muted-foreground', '#64748b')

  for (const edge of collectEdges()) {
    graph!.addEdge({
      source: { cell: edge.fromTable, port: `${edge.fromTable}.${edge.fromColumn}` },
      target: { cell: edge.toTable, port: `${edge.toTable}.${edge.toColumn}` },
      attrs: {
        line: {
          stroke: edge.kind === 'manual' ? manualColor : mutedColor,
          strokeWidth: 1.5,
          strokeDasharray: edge.kind === 'fk' ? '4 3' : '',
          sourceArrow: arrowMarker(edge.label, 'one', mutedColor),
          targetArrow: arrowMarker(edge.label, 'many', mutedColor),
        },
      },
      labels: edge.label
        ? [{ attrs: { text: { text: edge.label, fontSize: 9, fill: mutedColor } } }]
        : [],
      router: { name: 'er' },
      connector: { name: 'rounded' },
      zIndex: 1,
    })
  }
}

/** Port reference "table.column" → parts, null when malformed. */
function portTarget(endpoint: unknown) {
  const portId = (endpoint as { port?: unknown }).port
  const id =
    typeof portId === 'string' ? portId : (portId as { id?: string } | null)?.id
  if (!id) return null
  const [table, column] = id.split('.')
  return table && column ? { table, column } : null
}

let themeObserver: MutationObserver | null = null

onMounted(() => {
  if (!container.value) return
  graph = new Graph({
    container: container.value,
    // Track container resizes: browser windows change width after mount,
    // and the graph otherwise freezes at its initial size.
    autoResize: true,
    interacting: { nodeMovable: false, edgeMovable: false },
    grid: { size: 10, visible: true, type: 'dot' },
    connecting: {
      snap: true,
      allowBlank: false,
      allowLoop: false,
      allowMulti: false,
      highlight: true,
      createEdge: () =>
        graph!.createEdge({
          attrs: { line: { stroke: 'var(--primary)', strokeWidth: 1.5, strokeDasharray: '5 3' } },
          connector: { name: 'smooth' },
        }),
    },
    mousewheel: { enabled: true, modifiers: 'ctrl', factor: 1.1, maxScale: 2, minScale: 0.4 },
    panning: { enabled: true },
  })

  // Drag-connect: translate the temporary edge into the same connect event.
  graph.on('edge:connected', (payload) => {
    const newEdge = payload.edge
    const source = portTarget(newEdge.getSource())
    const target = portTarget(newEdge.getTarget())
    newEdge.remove()
    if (source && target) {
      emit('connect', {
        fromTable: source.table,
        fromColumn: source.column,
        toTable: target.table,
        toColumn: target.column,
      })
    }
  })

  render()

  // Re-resolve token colors when the theme flips.
  themeObserver = new MutationObserver(render)
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
})

watch(
  () => [props.tables, props.relations, props.declaredFks, props.fkColumnsByTable],
  render,
  { deep: true },
)

onBeforeUnmount(() => {
  themeObserver?.disconnect()
  graph?.dispose()
})
</script>

<template>
  <div ref="container" class="h-full w-full bg-background" />
</template>
