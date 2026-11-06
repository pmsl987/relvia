/**
 * navigator.clipboard is secure-context-only — plain-IP access (LAN dev)
 * is not one. Fall back to the legacy execCommand path so copy works
 * everywhere; both paths are fire-and-forget, no result is awaited.
 */
export function copyText(text: string): void {
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text)
    return
  }
  const area = document.createElement('textarea')
  area.value = text
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  document.execCommand('copy')
  area.remove()
}
