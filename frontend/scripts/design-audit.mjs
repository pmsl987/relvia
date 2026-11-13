/**
 * Design-system invariants as a runnable check (the 2026-10 design
 * refresh, enforced): token-only font sizes, a primary-color budget,
 * no hardcoded colors outside token fallbacks, inset hover shape,
 * step-only spacing, and named-or-default motion. Run via
 * `npm run design:audit`; CI runs it with the frontend suite.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SRC = 'src'
// Baseline after the 2026-10 refresh: 39 uses, all audited as
// selection / relation semantics / primary actions. The budget leaves
// room for legitimate growth and flags runaway decoration.
const PRIMARY_BUDGET = 50
// Semantic spacing (padding/margin/gap) may only use these steps
// (2/4/6/8/12/16/24px on Tailwind's 4px base). 0 stays free (resets).
// Functional reserves (an input padding aside for inline overlay
// buttons) are whitelisted with their reason.
const SPACING_STEPS = new Set(['0', '0.5', '1', '1.5', '2', '3', '4', '6'])
const SPACING_WHITELIST = new Set(['pr-12']) // FilterBar: run/clear overlay reserve
// Radius tiers: rounded (4px, controls/rows/inset cards), rounded-md
// (8px, L1 popovers), rounded-lg (16px, L2 dialogs), rounded-full
// (circular markers). Anything else — including rounded-sm/xl and
// arbitrary values — is off-system.
const RADIUS_ALLOWED = new Set(['rounded', 'rounded-md', 'rounded-lg', 'rounded-full'])

const violations = []
let primaryCount = 0

function walk(dir, files = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, files)
    else if (path.endsWith('.vue')) files.push(path)
  }
  return files
}

const isPrimitive = (path) => path.replaceAll('\\', '/').includes('components/ui/')
// The design studio renders every variant on purpose — its sample pages
// are documentation, not product surfaces.
const isStudio = (path) => path.replaceAll('\\', '/').includes('features/design/')

for (const path of walk(SRC)) {
  const lines = readFileSync(path, 'utf8').split('\n')
  lines.forEach((line, index) => {
    const at = `${path}:${index + 1}`

    if (/text-\[\d+px\]/.test(line)) {
      violations.push(`${at} arbitrary font size — use a size token (text-2xs/3xs/4xs)`)
    }

    for (const match of line.matchAll(/\brounded(-[a-z0-9]+)?(?=[ /"']|$)/g)) {
      if (!RADIUS_ALLOWED.has(match[0])) {
        violations.push(
          `${at} off-system radius ${match[0]} — use rounded / rounded-md / rounded-lg / rounded-full`,
        )
      }
    }

    for (const match of line.matchAll(/\b([pm][xytrbl]?|gap)-([0-9.]+)\b/g)) {
      const className = match[0]
      if (SPACING_WHITELIST.has(className)) continue
      if (!SPACING_STEPS.has(match[2])) {
        violations.push(
          `${at} off-step spacing ${className} — use one of 0.5/1/1.5/2/3/4/6`,
        )
      }
    }

    if (!isStudio(path)) {
      primaryCount += (line.match(/\b(?:text|bg|border)-primary\b/g) ?? []).length
    }

    // Hardcoded colors are allowed only as CSS-var read fallbacks.
    if ((/#[0-9a-fA-F]{6}\b/.test(line) || /\brgb\(/.test(line)) && !line.includes('tokenColor(')) {
      violations.push(`${at} hardcoded color — use a design token`)
    }

    // Motion is named or default: state feedback rides Tailwind's
    // implicit timing, ambient/attention loops are keyframes in
    // style.css, explicit curves are theme tokens (ease-back-out).
    if (/\b(?:ease|duration|delay|animate)-\[/.test(line)) {
      violations.push(`${at} arbitrary motion value — use a token or style.css keyframes`)
    }

    // Inset hover: menu/list rows highlight as an inset rounded block.
    // Weak data-row hovers (opacity variants) and the primitives
    // themselves are exempt.
    if (
      /\bhover:bg-accent\b/.test(line) &&
      !/\bhover:bg-accent\/\d+/.test(line) &&
      !line.includes('rounded') &&
      !isPrimitive(path)
    ) {
      violations.push(`${at} full-width hover — inset shape is mx-1 rounded-md`)
    }
  })
}

if (primaryCount > PRIMARY_BUDGET) {
  violations.push(
    `primary color budget exceeded: ${primaryCount} uses (budget ${PRIMARY_BUDGET}) — ` +
      'primary is for selection, relation semantics, and primary actions only',
  )
}

if (violations.length > 0) {
  console.error(`design:audit — ${violations.length} violation(s)`)
  for (const violation of violations) console.error(`  ${violation}`)
  process.exit(1)
}
console.log(`design:audit — ok (primary ${primaryCount}/${PRIMARY_BUDGET})`)
