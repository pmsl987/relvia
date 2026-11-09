---
name: browser-probe
description: Verify a frontend style/interaction change by driving the dev page with playwright-core and asserting measurable DOM facts (geometry, colors, visibility). Use for layout math, clamps, menu placement, theme resolution — not for aesthetic judgement or WebView2-native behavior.
---

# Browser-probe a frontend change

Drive the live dev page and assert numbers. The harness automates the
environment and the standard journey; the assertions are written per
probe — that part is the actual debugging and stays manual.

## 1. Prerequisites

Dev services up (see the run-dev skill): vite on 5173, backend on 8787.
The standard journey assumes a saved connection to a local MySQL with
at least one table.

## 2. Harness

`frontend/scripts/probe-lib.mjs` (committed):

- `launchProbe({ headless, width, height })` → `{ browser, page }` —
  system Edge (`channel: 'msedge'`); `headless: false` (default) lets
  the user watch the run
- `openFirstTable(page)` — connection → schema → dbl-click table
- `openQueryTab(page)` — Ctrl+T on the current context
- `rect(page, selector)` — rounded bounding rect of the first match
- `styleValue(page, selector, property)` — resolved CSS value

Handy raw selectors: menu card `body > div.fixed.z-50`, editor
`.cm-editor`, query split `[data-split]`.

## 3. Write and run

Probe scripts live at the `frontend/` root (module resolution needs
frontend's node_modules — /tmp or other directories do not work) and
are deleted after the run; only the library is committed.

```js
import { launchProbe, openFirstTable, rect } from './scripts/probe-lib.mjs'

const { browser, page } = await launchProbe()
try {
  await openFirstTable(page)
  // interact: page.mouse for drags/right-clicks, page.keyboard for
  // shortcuts, locators for clicks — then assert on measurable facts
  const r = await rect(page, 'body > div.fixed.z-50')
  // compare against the height passed to launchProbe — Node has no window
  if (!r || r.bottom > 800) process.exitCode = 1
} finally {
  await browser.close()
}
```

Run with `node <script>.mjs` from `frontend/`.

## 4. Known pitfalls

- `page.evaluate` runs in the page — Node-side variables are not in
  scope there. Return plain data from evaluate, compare in Node.
- Prefer `locator.waitFor()` over fixed sleeps mid-journey; the final
  data wait in `openFirstTable` is a deliberate fixed timeout.
- A probe breaking after a UI change usually means a selector drifted —
  fix it in probe-lib first, then re-run.
- Flaky timing: lengthen waits before suspecting the code.

## Boundaries

Aesthetic judgement (spacing taste, icon placement) needs the user's
eyes; WebView2-native behavior (window chrome, system dialogs) is out
of reach from the browser. A probe that keeps catching real
regressions belongs in vitest, not as a recurring probe — most run
once and die.
