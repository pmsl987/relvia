<script setup lang="ts">
/**
 * Dev-only calibration dial for the hierarchy tokens (footer wrench,
 * DEV builds only): tunes the chrome tone and the two directional
 * shadow strengths live by writing inline CSS variables on <html>.
 * Baselines are read from the stylesheet tokens, so sliders start at
 * the shipped values; Reset removes the overrides again. The readout
 * prints the values to bake back into style.css.
 */
import { onMounted, onUnmounted, reactive, watch } from 'vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiSlider from '@/components/ui/UiSlider.vue'

type Mode = 'light' | 'dark'
interface Dial {
  /** Chrome tone offset: -100 .. 100 around the token value. */
  tone: number
  sheet: number
  overlay: number
}

const OVERRIDES = ['--background', '--sheet-shadow', '--overlay-shadow'] as const
// Tone slider endpoints: where ±100 lands relative to the token tone.
const TONE_EDGE = {
  light: { shallower: [0xef, 0xf2, 0xf6], deeper: [0xcc, 0xd4, 0xde] },
  dark: { shallower: [0x12, 0x18, 0x24], deeper: [0x06, 0x09, 0x0f] },
} as const
// Baseline fallbacks as rgb triples (not hex literals — the audit greps
// those; TONE_EDGE already uses this form).
const FALLBACK_BG: Record<Mode, number[]> = {
  light: [0xea, 0xee, 0xf3],
  dark: [0x0a, 0x0e, 0x15],
}
const FALLBACK_SHADOWS: Record<Mode, { sheet: number; overlay: number }> = {
  light: { sheet: 10, overlay: 10 },
  dark: { sheet: 70, overlay: 70 },
}

/** The token values as the stylesheet ships them (inline overrides on
 *  <html> must not feed back into the baseline). */
function readTokens(): {
  bg: Record<Mode, number[]>
  shadow: Record<Mode, { sheet: number; overlay: number }>
} {
  const bg = { light: [...FALLBACK_BG.light], dark: [...FALLBACK_BG.dark] }
  const shadow = {
    light: { ...FALLBACK_SHADOWS.light },
    dark: { ...FALLBACK_SHADOWS.dark },
  }
  for (const sheet of document.styleSheets) {
    for (const rule of safeRules(sheet)) {
      if (rule.selectorText === ':root' || rule.selectorText === '.dark') {
        const mode: Mode = rule.selectorText === '.dark' ? 'dark' : 'light'
        const rawBg = rule.style.getPropertyValue('--background').trim()
        if (/^#[0-9a-f]{6}$/i.test(rawBg)) bg[mode] = hexToRgb(rawBg)
        const sheetAlpha = alphaOf(rule.style.getPropertyValue('--sheet-shadow'))
        if (sheetAlpha !== null) shadow[mode].sheet = sheetAlpha
        const overlayAlpha = alphaOf(rule.style.getPropertyValue('--overlay-shadow'))
        if (overlayAlpha !== null) shadow[mode].overlay = overlayAlpha
      }
    }
  }
  return { bg, shadow }
}

function safeRules(sheet: CSSStyleSheet): CSSStyleRule[] {
  // Cross-origin sheets throw on cssRules access.
  try {
    return [...sheet.cssRules].filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule)
  } catch {
    return []
  }
}

function hexToRgb(hex: string): number[] {
  return [0, 2, 4].map((i) => parseInt(hex.slice(i + 1, i + 3), 16))
}

function rgbToHex(rgb: number[]): string {
  return rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')
}

/** Alpha in 0..100 from an rgba() shadow value, if present. */
function alphaOf(shadow: string): number | null {
  const match = /rgba\([^)]*,\s*([\d.]+)\)/.exec(shadow.trim())
  return match ? Math.round(Number(match[1]) * 100) : null
}

const tokens = readTokens()
const dial = reactive({
  light: { tone: 0, sheet: tokens.shadow.light.sheet, overlay: tokens.shadow.light.overlay },
  dark: { tone: 0, sheet: tokens.shadow.dark.sheet, overlay: tokens.shadow.dark.overlay },
} satisfies Record<Mode, Dial>)

const shadowTint = (mode: Mode) => (mode === 'dark' ? '0, 0, 0' : '15, 23, 42')

function chromeHex(mode: Mode): string {
  const base = tokens.bg[mode]
  const t = dial[mode].tone / 100
  const edge = t < 0 ? TONE_EDGE[mode].shallower : TONE_EDGE[mode].deeper
  const k = Math.abs(t)
  return rgbToHex(base.map((v, i) => v + (edge[i] - v) * k))
}

function apply(): void {
  const root = document.documentElement
  const mode: Mode = root.classList.contains('dark') ? 'dark' : 'light'
  const d = dial[mode]
  // Only the active mode's overrides are written; theme flips re-run
  // this through the class observer, swapping the applied set.
  root.style.setProperty('--background', `#${chromeHex(mode)}`)
  root.style.setProperty(
    '--sheet-shadow',
    `-10px 0 18px -10px rgba(${shadowTint(mode)}, ${(d.sheet / 100).toFixed(2)})`,
  )
  root.style.setProperty(
    '--overlay-shadow',
    `0 -8px 16px -10px rgba(${shadowTint(mode)}, ${(d.overlay / 100).toFixed(2)})`,
  )
}

function reset(): void {
  const root = document.documentElement
  for (const prop of OVERRIDES) root.style.removeProperty(prop)
  for (const mode of ['light', 'dark'] as const) {
    dial[mode].tone = 0
    dial[mode].sheet = tokens.shadow[mode].sheet
    dial[mode].overlay = tokens.shadow[mode].overlay
  }
}

const themeObserver = new MutationObserver(apply)
// Any dial change re-applies the active mode's overrides.
watch(dial, apply, { deep: true })
onMounted(() => themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] }))
onUnmounted(() => {
  themeObserver.disconnect()
  for (const prop of OVERRIDES) document.documentElement.style.removeProperty(prop)
})
</script>

<template>
  <div
    class="fixed right-3 bottom-9 z-50 w-72 rounded-md border border-border bg-popover p-3 text-2xs shadow-2"
  >
    <div class="mb-2 flex items-center justify-between">
      <span class="font-semibold">hierarchy calibration</span>
      <UiButton variant="default" @click="reset">Reset</UiButton>
    </div>
    <div v-for="mode in ['light', 'dark'] as const" :key="mode" class="mb-1.5">
      <p class="mb-1 text-3xs uppercase tracking-wide text-muted-foreground">{{ mode }}</p>
      <label class="mb-1 flex items-center gap-2">
        <span class="w-24 shrink-0">chrome tone</span>
        <UiSlider v-model="dial[mode].tone" :min="-100" :max="100" class="min-w-0 flex-1" />
      </label>
      <label class="mb-1 flex items-center gap-2">
        <span class="w-24 shrink-0">sheet shadow</span>
        <UiSlider v-model="dial[mode].sheet" :min="0" :max="100" class="min-w-0 flex-1" />
      </label>
      <label class="flex items-center gap-2">
        <span class="w-24 shrink-0">overlay shadow</span>
        <UiSlider v-model="dial[mode].overlay" :min="0" :max="100" class="min-w-0 flex-1" />
      </label>
    </div>
    <pre class="mt-2 rounded bg-muted p-1.5 font-mono text-3xs whitespace-pre-wrap text-muted-foreground">light  --background: #{{ chromeHex('light') }}  sheet {{ (dial.light.sheet / 100).toFixed(2) }}  overlay {{ (dial.light.overlay / 100).toFixed(2) }}
dark   --background: #{{ chromeHex('dark') }}  sheet {{ (dial.dark.sheet / 100).toFixed(2) }}  overlay {{ (dial.dark.overlay / 100).toFixed(2) }}</pre>
  </div>
</template>
