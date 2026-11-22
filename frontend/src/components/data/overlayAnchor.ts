/** Anchored-overlay placement for the date editor's chip and month
 * panel, both teleported to <body>: the grid cell is an overflow-hidden
 * clipper (truncate) AND the containing block (sticky/absolute), so
 * anything anchored below its row-height box would paint zero pixels.
 * Placement: below the anchoring cell, flipped above it when the
 * window's bottom edge is too close, clamped to the window on the
 * left. Pure math — every DOM read (cell rect, overlay size, window)
 * arrives as an argument. */
export interface AnchorBox {
  left: number
  top: number
  right: number
  bottom: number
}

export interface OverlaySize {
  width: number
  height: number
}

export function overlayPosition(
  cell: AnchorBox,
  frame: AnchorBox,
  size: OverlaySize,
  gap = 4,
): { left: number; top: number } {
  const below = cell.bottom + gap
  const top =
    below + size.height <= frame.bottom
      ? below
      : Math.max(frame.top, cell.top - gap - size.height)
  const left = Math.min(
    Math.max(frame.left, cell.left),
    Math.max(frame.left, frame.right - size.width),
  )
  return { left, top }
}
