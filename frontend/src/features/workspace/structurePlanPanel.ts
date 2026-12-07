/**
 * The structure page's plan bar height, persisted across sessions —
 * the user's last drag is the opening height on the next visit; with
 * nothing stored, the panel falls back to measuring a third of the
 * card. A stored height still clamps to the current window (the
 * panel's own mount-time math).
 */
import { ref } from 'vue'

const HEIGHT_KEY = 'kingfisher.structurePlanHeight'

/** -1 = nothing stored; the panel measures its fallback instead. */
function initialHeight(): number {
  const saved = Number(localStorage.getItem(HEIGHT_KEY))
  return Number.isFinite(saved) && saved >= 48 ? saved : -1
}

const height = ref(initialHeight())

export function persistPlanHeight(value: number): void {
  height.value = value
  localStorage.setItem(HEIGHT_KEY, String(value))
}

export function usePlanHeight() {
  return { planHeight: height }
}
