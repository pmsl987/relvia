import { describe, expect, it } from 'vitest'
import { overlayPosition } from './overlayAnchor'

const frame = { left: 8, top: 8, right: 992, bottom: 792 }

describe('overlayPosition', () => {
  it('anchors below the cell when the frame has room', () => {
    const cell = { left: 100, top: 200, right: 180, bottom: 228 }
    expect(overlayPosition(cell, frame, { width: 200, height: 160 })).toEqual({
      left: 100,
      top: 232,
    })
  })

  it('flips above the cell when below would cross the frame bottom', () => {
    const cell = { left: 100, top: 700, right: 180, bottom: 728 }
    expect(overlayPosition(cell, frame, { width: 200, height: 160 })).toEqual({
      left: 100,
      top: 700 - 4 - 160,
    })
  })

  it('pins to the frame top when even the flipped fit is taller than the room', () => {
    // A cell taller than the window (degenerate, but the clamp is the
    // safety net): below does not fit, above does not either.
    const cell = { left: 100, top: 20, right: 180, bottom: 700 }
    expect(overlayPosition(cell, frame, { width: 200, height: 160 })).toEqual({
      left: 100,
      top: 8,
    })
  })

  it('clamps the left when the overlay would cross the frame right', () => {
    const cell = { left: 900, top: 200, right: 980, bottom: 228 }
    expect(overlayPosition(cell, frame, { width: 200, height: 160 })).toEqual({
      left: 992 - 200,
      top: 232,
    })
  })

  it('never lets a wider-than-frame overlay leave the frame left', () => {
    const cell = { left: 400, top: 200, right: 480, bottom: 228 }
    expect(overlayPosition(cell, frame, { width: 1200, height: 160 })).toEqual({
      left: 8,
      top: 232,
    })
  })
})
