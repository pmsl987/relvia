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
// room for legitimate growth and flags runaway decoration. +2 (2026-11):
// the checkbox editor cell's focused wash and the icon mark cell's
// focused wash — selection-state semantics. +1 (2026-11-26): the
// checkbox primitive's checked fill (border + fill + icon count as one
// control) — the checked state is the selection indicator's own family.
// 2026-12-13: the status-color cut lands at 52 uses — budget kept.
// 2026-12-13: the status-color cut lands at 52 uses — budget kept.
// 2026-12-16: the reka slider rebuild lands at 55 — the fill and thumb
// moved from raw CSS variables to token classes; the slider's value
// indication is its own control family (the checkbox-fill precedent).
const PRIMARY_BUDGET = 55
// Semantic spacing (padding/margin/gap) may only use these steps
// (2/4/6/8/12/16/24px on Tailwind's 4px base). 0 stays free (resets).
// Functional reserves (an input padding aside for inline overlay
// buttons) are whitelisted with their reason.
const SPACING_STEPS = new Set(['0', '0.5', '1', '1.5', '2', '3', '4', '6'])
const SPACING_WHITELIST = new Set(['pr-12']) // FilterBar: run/clear overlay reserve
// Radius tiers: rounded (2px, controls/rows/inset cards), rounded-md
// (4px, L1 popovers), rounded-lg (4px, L2 dialogs), rounded-full
// (circular markers). A direction qualifier (rounded-t, rounded-t-md)
// narrows where the radius applies, not which tier it is — normalized
// away before the check. Anything else — including rounded-sm/xl and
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

    for (const match of line.matchAll(/\brounded(?:-[trbl]{1,4})?(?:-[a-z0-9.[\]]+)?/g)) {
      // Normalize the direction qualifier away (rounded-t-md is the
      // popover tier on the top edge, not a new tier). The old
      // lookahead form stopped at the second hyphen and never matched
      // qualified tokens at all.
      const tier = match[0].replace(/^rounded(?:-[trbl]{1,4})?/, 'rounded')
      if (!RADIUS_ALLOWED.has(tier)) {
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
      primaryCount += (line.match(/\b(?:text|bg|border|ring)-primary\b/g) ?? []).length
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

// WCAG AA contrast on the palette itself: text roles must clear 4.5:1
// on card in both themes. The semantic fills (warning/success/error/
// info) are exempt — they tint backs and washes, not text; their -text
// variants are the readable pair. Parsed from style.css so the check
// tracks the real tokens, and the resolver evaluates the derivation
// formulas the status-color rule system ships (var() references and
// oklch-from channel deltas), so the audit follows the rule, not a
// copied snapshot of it.
const CONTRAST_MIN = 4.5
const CONTRAST_PAIRS = [
  ['foreground', 'card'],
  ['foreground', 'background'],
  ['muted-foreground', 'card'],
  ['muted-foreground', 'background'],
  ['muted-foreground', 'muted'],
  ['warning-text', 'card'],
  ['success-text', 'card'],
  ['error-text', 'card'],
  ['info-text', 'card'],
  ['warning-text', 'background'],
  ['success-text', 'background'],
  ['error-text', 'background'],
  ['info-text', 'background'],
]
// Text on its own 12% wash — badges composite the base over the pane,
// so the readable pair is the ink against the mixed back, not the
// bare card. The mix interpolates in sRGB, matching color-mix(in srgb).
const WASH_PAIRS = [
  ['success-text', 'success', 0.12, 'card'],
  ['warning-text', 'warning', 0.12, 'card'],
  ['error-text', 'error', 0.12, 'card'],
  ['info-text', 'info', 0.12, 'card'],
]

function blockTokens(css, opener) {
  const start = css.indexOf(opener)
  const end = css.indexOf('}', start)
  const tokens = {}
  for (const match of css.slice(start, end).matchAll(/--([a-z-]+):\s*([^;]+);/g)) {
    tokens[match[1]] = match[2].trim()
  }
  return tokens
}

// sRGB ↔ oklch via the standard oklab transforms.
function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}
function linearToSrgb(c) {
  const v = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
  return Math.min(1, Math.max(0, v))
}
function hexToOklch(hex) {
  const rgb = [1, 3, 5].map((i) => srgbToLinear(parseInt(hex.slice(i, i + 2), 16) / 255))
  const l = 0.4122214708 * rgb[0] + 0.5363325363 * rgb[1] + 0.0514459929 * rgb[2]
  const m = 0.2119034982 * rgb[0] + 0.6806995451 * rgb[1] + 0.1073969566 * rgb[2]
  const s = 0.0883024619 * rgb[0] + 0.2817188376 * rgb[1] + 0.6299787005 * rgb[2]
  const [lr, mr, sr] = [Math.cbrt(l), Math.cbrt(m), Math.cbrt(s)]
  const L = 0.2104542553 * lr + 0.793617785 * mr - 0.0040720468 * sr
  const A = 1.9779984951 * lr - 2.428592205 * mr + 0.4505937099 * sr
  const B = 0.0259040371 * lr + 0.7827717662 * mr - 0.808675766 * sr
  return { l: L, c: Math.hypot(A, B), h: (Math.atan2(B, A) * 180) / Math.PI }
}
function oklchToHex(l, c, h) {
  const rad = (h * Math.PI) / 180
  const a = c * Math.cos(rad)
  const b = c * Math.sin(rad)
  const lr = l + 0.3963377774 * a + 0.2158037573 * b
  const mr = l - 0.1055613458 * a - 0.0638541728 * b
  const sr = l - 0.0894841775 * a - 1.291485548 * b
  const [lc, mc, sc] = [lr ** 3, mr ** 3, sr ** 3]
  const rgb = [
    4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc,
    -1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc,
    -0.0041960863 * lc - 0.7034186147 * mc + 1.707614701 * sc,
  ]
  return `#${rgb
    .map(linearToSrgb)
    .map((v) => Math.round(v * 255))
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')}`
}

// The channel deltas the stylesheet ships: `l - 0.2`, `min(l + 0.12, 1)`,
// `c * 0.85`, or the bare channel. Anything else fails resolution and
// the check reports it loudly instead of skipping.
function evalChannel(expr, kind, value) {
  const form = expr.replaceAll(' ', '')
  if (form === kind) return value
  let m = new RegExp(`^${kind}-([\\d.]+)$`).exec(form)
  if (m) return value - parseFloat(m[1])
  m = new RegExp(`^min\\(${kind}\\+([\\d.]+),([\\d.]+)\\)$`).exec(form)
  if (m) return Math.min(value + parseFloat(m[1]), parseFloat(m[2]))
  m = new RegExp(`^min\\(${kind}-([\\d.]+),([\\d.]+)\\)$`).exec(form)
  if (m) return Math.min(value - parseFloat(m[1]), parseFloat(m[2]))
  m = new RegExp(`^${kind}\\*([\\d.]+)$`).exec(form)
  if (m) return value * parseFloat(m[1])
  return null
}

function resolveColor(value, tokens, depth = 0) {
  if (depth > 8 || value === undefined) return null
  const form = value.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(form)) return form
  const varRef = /^var\(--([a-z-]+)\)$/.exec(form)
  if (varRef) {
    const next = tokens[varRef[1]]
    return next ? resolveColor(next, tokens, depth + 1) : null
  }
  // The calc content allows one nesting level (min(l + 0.12, 1)).
  const ok =
    /^oklch\(from\s+(\S+)\s+calc\(((?:[^()]|\([^()]*\))+)\)\s+(calc\(((?:[^()]|\([^()]*\))+)\)|c)\s+h\)$/.exec(
      form,
    )
  if (ok) {
    const base = resolveColor(ok[1], tokens, depth + 1)
    if (!base) return null
    const { l, c, h } = hexToOklch(base)
    const nl = evalChannel(ok[2], 'l', l)
    const nc = evalChannel(ok[4] ?? 'c', 'c', c)
    if (nl === null || nc === null || nl < 0) return null
    return oklchToHex(nl, nc, h)
  }
  return null
}

function luminance(hex) {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const linear = channels.map(srgbToLinear)
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

function contrast(a, b) {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

const styleCss = readFileSync(join(SRC, 'style.css'), 'utf8')
const lightTokens = blockTokens(styleCss, ':root {')
// The dark lookup inherits the light table so var() references into
// :root-only tokens (--success-base and friends) resolve.
const darkTokens = { ...lightTokens, ...blockTokens(styleCss, '.dark {') }

// Every mapped color must resolve in both themes: a token dropped
// from one block leaves its utilities inheriting whatever the nearest
// ancestor paints (the light error-foreground regression).
for (const match of styleCss
  .slice(styleCss.indexOf('@theme inline {'))
  .matchAll(/--color-[a-z-]+:\s*var\(--([a-z-]+)\)/g)) {
  for (const [theme, tokens] of [
    ['light', lightTokens],
    ['dark', darkTokens],
  ]) {
    if (!resolveColor(tokens[match[1]], tokens)) {
      violations.push(`style.css ${theme}: --${match[1]} is mapped in @theme but missing or unresolvable`)
    }
  }
}

// Text on its own 12% wash — badges composite the base over the pane,
// so the readable pair is the ink against the mixed back, not the
// bare card. The mix interpolates in sRGB, matching color-mix(in srgb).
function washOver(base, bg, share) {
  const channel = (i) =>
    Math.round(
      parseInt(base.slice(i, i + 2), 16) * share + parseInt(bg.slice(i, i + 2), 16) * (1 - share),
    )
  const hex = (v) => v.toString(16).padStart(2, '0')
  return `#${hex(channel(1))}${hex(channel(3))}${hex(channel(5))}`
}

for (const [theme, tokens] of [
  ['light', lightTokens],
  ['dark', darkTokens],
]) {
  for (const [fg, bg] of CONTRAST_PAIRS) {
    const fgColor = resolveColor(tokens[fg], tokens)
    const bgColor = resolveColor(tokens[bg], tokens)
    if (!fgColor || !bgColor) {
      violations.push(`style.css ${theme}: cannot resolve --${fg} or --${bg} for the contrast check`)
      continue
    }
    const ratio = contrast(fgColor, bgColor)
    if (ratio < CONTRAST_MIN) {
      violations.push(
        `style.css ${theme}: --${fg} on --${bg} contrasts ${ratio.toFixed(2)}:1 ` +
          `(min ${CONTRAST_MIN}) — darken the text role`,
      )
    }
  }
}

// The 12% wash pairs run in light only. At the dark card's lightness a
// 12% pastel-on-pastel composite cannot reach 4.5:1 for the darker
// bases (error tops out ≈4.1:1 even at full ink lightness) — dark
// badge text rides the ink-on-card pair instead, and the gap is a
// recorded trade-off (docs/design.md, 状态色).
for (const [fg, baseVar, share, bg] of WASH_PAIRS) {
  const tokens = lightTokens
  const fgColor = resolveColor(tokens[fg], tokens)
  const base = resolveColor(tokens[baseVar], tokens)
  const bgColor = resolveColor(tokens[bg], tokens)
  if (!fgColor || !base || !bgColor) {
    violations.push(`style.css light: cannot resolve the --${fg} wash pair for the contrast check`)
    continue
  }
  const ratio = contrast(fgColor, washOver(base, bgColor, share))
  if (ratio < CONTRAST_MIN) {
    violations.push(
      `style.css light: --${fg} on its --${baseVar} wash contrasts ${ratio.toFixed(2)}:1 ` +
        `(min ${CONTRAST_MIN}) — deepen the ink floor`,
    )
  }
}

if (violations.length > 0) {
  console.error(`design:audit — ${violations.length} violation(s)`)
  for (const violation of violations) console.error(`  ${violation}`)
  process.exit(1)
}
console.log(`design:audit — ok (primary ${primaryCount}/${PRIMARY_BUDGET})`)
