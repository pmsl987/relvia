/**
 * Graph algorithms for the ER canvas: the concentric topological
 * layout, and related-table collection over the relation adjacency.
 */

interface LayoutEdge {
  from_table: string
  to_table: string
}

/**
 * Compute concentric ring positions from relation topology.
 * Priority: saved positions > topological > caller's fallback.
 */
export function computeTopologicalLayout(
  tables: { name: string }[],
  edges: LayoutEdge[],
): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>()
  if (tables.length === 0) return positions

  // Build undirected adjacency.
  const adjacency = new Map<string, Set<string>>()
  const addEdge = (a: string, b: string) => {
    if (a === b) return // self-references don't affect table placement
    ;(adjacency.get(a) ?? adjacency.set(a, new Set()).get(a)!).add(b)
    ;(adjacency.get(b) ?? adjacency.set(b, new Set()).get(b)!).add(a)
  }
  for (const edge of edges) {
    addEdge(edge.from_table, edge.to_table)
  }

  // Degree ranking to find the hub (most connected table).
  const ranked = tables
    .map((table) => ({ name: table.name, degree: adjacency.get(table.name)?.size ?? 0 }))
    .sort((a, b) => b.degree - a.degree)

  const hub = ranked[0]?.name
  if (!hub) return positions

  // BFS ring assignment: hub = level 0, direct connections = 1, etc.
  const levels = new Map<string, number>()
  const visited = new Set<string>([hub])
  let frontier = [hub]
  let level = 0
  while (frontier.length > 0) {
    for (const table of frontier) levels.set(table, level)
    const next: string[] = []
    for (const table of frontier) {
      for (const neighbor of adjacency.get(table) ?? []) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor)
          next.push(neighbor)
        }
      }
    }
    frontier = next
    level++
  }

  // Unreached tables go to the outermost ring.
  const maxLevel = Math.max(...levels.values(), 0)
  for (const table of tables) {
    if (!levels.has(table.name)) levels.set(table.name, maxLevel + 1)
  }

  // Group by ring, position on concentric circles.
  const rings = new Map<number, string[]>()
  for (const [table, ringLevel] of levels) {
    if (!rings.has(ringLevel)) rings.set(ringLevel, [])
    rings.get(ringLevel)!.push(table)
  }

  const CENTER_X = 420
  const CENTER_Y = 320
  const FIRST_RING_RADIUS = 300
  const RING_GAP = 280

  for (const [ringLevel, ringTables] of [...rings.entries()].sort((a, b) => a[0] - b[0])) {
    if (ringLevel === 0) {
      const first = ringTables[0]
      if (first) positions.set(first, { x: CENTER_X, y: CENTER_Y })
      // Multiple level-0 tables (disconnected hubs): offset horizontally.
      ringTables.slice(1).forEach((table, index) => {
        positions.set(table, { x: CENTER_X + (index + 1) * 260, y: CENTER_Y })
      })
      continue
    }

    const radius = FIRST_RING_RADIUS + (ringLevel - 1) * RING_GAP
    const angleStep = (2 * Math.PI) / ringTables.length
    ringTables.forEach((table, index) => {
      const angle = index * angleStep - Math.PI / 2 // start at top
      positions.set(table, {
        x: Math.round(CENTER_X + radius * Math.cos(angle)),
        y: Math.round(CENTER_Y + radius * Math.sin(angle)),
      })
    })
  }

  return positions
}

/** Direct neighbors of a key over the undirected relation adjacency,
 *  or the whole connected component (BFS) — minus the shown keys. */
export function relatedTableKeys(
  key: string,
  whole: boolean,
  undirected: [string, string][],
  shownKeys: Set<string>,
): string[] {
  const adjacency = new Map<string, string[]>()
  const link = (from: string, to: string) => {
    const list = adjacency.get(from)
    if (list) list.push(to)
    else adjacency.set(from, [to])
  }
  for (const [from, to] of undirected) {
    link(from, to)
    link(to, from)
  }
  const collect = (keys: string[]): string[] =>
    [...new Set(keys)].filter((candidate) => !shownKeys.has(candidate))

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
