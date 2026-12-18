/**
 * Pixel-exact card and port geometry for the ER canvas. The constants
 * mirror ErTableNode's CSS (border-box): h-7 header with border-b = 28,
 * h-[19px] rows, h-[14px] collapse row, 1px card border all around —
 * any CSS change there must be mirrored here, and vice versa. Port
 * anchors and node heights derive from these.
 */
export const NODE_WIDTH = 192
export const HEADER_HEIGHT = 28
export const ROW_HEIGHT = 19
export const COLLAPSE_ROW_HEIGHT = 14
export const CARD_BORDER_WIDTH = 1
const ROW_CENTER = ROW_HEIGHT / 2

/** Collapse-row anchor id suffix: edges to hidden columns converge
 *  here while the card is collapsed (overview mode). */
export const COLLAPSE_ANCHOR = '@collapse'

/** Parse a port id back into node key + column: ids are
 *  `${nodeKey}.${column}@L/R`, and node keys carry dots of their own,
 *  so the column is the segment after the last dot. A malformed or
 *  missing id yields null. */
export function parsePortId(
  id: string | null | undefined,
): { nodeKey: string; column: string } | null {
  if (!id) return null
  const clean = id.replace(/@[LR]$/, '')
  const dot = clean.lastIndexOf('.')
  if (dot < 0) return null
  return { nodeKey: clean.slice(0, dot), column: clean.slice(dot + 1) }
}

/** Exact node height for the visible column count. */
export function nodeHeight(visibleCount: number, hasMore: boolean): number {
  return (
    CARD_BORDER_WIDTH * 2 +
    HEADER_HEIGHT +
    Math.max(1, visibleCount) * ROW_HEIGHT +
    (hasMore ? COLLAPSE_ROW_HEIGHT : 0)
  )
}

/** Visible-column signature per node — ports rebuild only when it changes. */
export function portsSignatureOf(
  visible: { name: string }[],
  isExpanded: boolean,
  hasMore: boolean,
): string {
  // hasMore matters: the anchor pair sits on the footer row, so a metadata
  // refresh that only changes the hidden count must still rebuild.
  return JSON.stringify([visible.map((column) => column.name), isExpanded, hasMore])
}

/** Which side of a card points toward the other card (the edge exits the
 *  nearest side — the "curve flows out of the nearest edge" feel). */
export function portSideOf(thisX: number, otherX: number): 'L' | 'R' {
  return thisX <= otherX ? 'R' : 'L'
}

/** Build dual-side ports for the VISIBLE columns at their display row
 *  centers, plus the collapse-row anchor when the footer exists. */
export function buildPorts(nodeKey: string, visible: { name: string }[]) {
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
      // gone from metadata) still need a target below the last row.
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
