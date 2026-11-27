/**
 * navigator.clipboard is secure-context-only — plain-IP access (LAN dev)
 * is not one. Fall back to the legacy execCommand path so copy works
 * everywhere; both paths are fire-and-forget, no result is awaited.
 */
export function copyText(text: string): void {
  // navigator itself may be absent in non-browser runtimes (headless
  // tests) — read it through globalThis and narrow.
  const clipboard = (globalThis.navigator as Navigator | undefined)?.clipboard
  if (clipboard?.writeText) {
    clipboard.writeText(text).catch(() => {
      // A refused write (permission, lost focus) falls back too.
      writeThroughCommand(text)
    })
    return
  }
  writeThroughCommand(text)
}

function writeThroughCommand(text: string): void {
  // No DOM either (headless environments): nothing to write through.
  if (!globalThis.document) return
  const area = document.createElement('textarea')
  area.value = text
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  document.execCommand('copy')
  area.remove()
}
