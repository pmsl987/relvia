/**
 * Shared harness for one-off browser probes against the dev server:
 * launch, the standard open-a-table journey, and DOM measurement
 * helpers. Probe scripts import from here, run against the vite page
 * (localhost:5173), and are deleted after use — only this library is
 * committed.
 *
 * Equivalence note: the desktop WebView2 loads the same vite page, so
 * probes validate page-level behavior (layout, colors, interactions);
 * native shell bridges (window chrome, system dialogs) stay out of
 * reach.
 */
import { chromium } from 'playwright-core'

const APP_URL = 'http://localhost:5173'

/** System Edge via channel (no bundled browser binaries here);
 *  headless: false lets the user watch the run. */
export async function launchProbe({ headless = false, width = 1280, height = 800 } = {}) {
  const browser = await chromium.launch({ channel: 'msedge', headless })
  const page = await browser.newPage()
  await page.setViewportSize({ width, height })
  return { browser, page }
}

/** Open the first saved connection -> schema -> table, wait for data.
 *  Expansion lives on the chevrons (a row click only selects); the
 *  table opens on a double-click. */
export async function openFirstTable(page) {
  await page.goto(APP_URL)
  const connection = page.locator('[role="treeitem"][aria-expanded] svg.lucide-chevron-right').first()
  await connection.waitFor()
  await connection.click()
  const schema = page.locator('[role="treeitem"]:has(svg.lucide-database) svg.lucide-chevron-right').first()
  await schema.waitFor()
  await schema.click()
  const table = page.locator('[role="treeitem"]:has(svg.lucide-table)').first()
  await table.waitFor()
  await table.dblclick()
  await page.waitForTimeout(1500) // tab opens, columns and rows stream in
}

/** Ctrl+T on the current tab's context. */
export async function openQueryTab(page) {
  await page.keyboard.press('Control+T')
  await page.waitForSelector('.cm-editor')
}

/** Rounded bounding rect of the first match, null when absent. */
export async function rect(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return {
      x: Math.round(r.x),
      y: Math.round(r.y),
      width: Math.round(r.width),
      height: Math.round(r.height),
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      left: Math.round(r.left),
      right: Math.round(r.right),
    }
  }, selector)
}

/** Resolved CSS property of the first match (theme/token checks). */
export async function styleValue(page, selector, property) {
  return page.evaluate(
    ([sel, prop]) => {
      const el = document.querySelector(sel)
      return el ? getComputedStyle(el).getPropertyValue(prop) : null
    },
    [selector, property],
  )
}
