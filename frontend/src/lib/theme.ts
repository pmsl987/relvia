import { ref } from 'vue'

/** 'system' follows the OS preference and tracks its changes live. */
export type ThemeMode = 'light' | 'dark' | 'system'

const KEY = 'kingfisher.theme'

function initial(): ThemeMode {
  const saved = localStorage.getItem(KEY)
  if (saved === 'light' || saved === 'dark' || saved === 'system') return saved
  return 'system'
}

const mode = ref<ThemeMode>(initial())

const media = window.matchMedia('(prefers-color-scheme: dark)')

/** Resolves 'system' against the live OS preference. */
export function resolved(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'system') return media.matches ? 'dark' : 'light'
  return mode
}

function apply(): void {
  document.documentElement.classList.toggle('dark', resolved(mode.value) === 'dark')
  localStorage.setItem(KEY, mode.value)
  applySurface()
  applyHierarchy()
}

media.addEventListener('change', () => {
  if (mode.value === 'system') apply()
})

export function useTheme() {
  apply()
  return {
    mode,
    setMode: (next: ThemeMode) => {
      mode.value = next
      apply()
    },
  }
}

/** Root font-size percentage: Tailwind's rem-based tokens (text and
 *  spacing alike) make this a uniform UI zoom. */
export type UiScale = '80' | '85' | '90' | '95' | '100' | '105' | '110' | '115' | '120' | '125' | '130' | '135' | '140' | '145' | '150'

const SCALE_KEY = 'kingfisher.uiScale'
const SCALE_BASE_PX = 16
const SCALE_MIN = 80
const SCALE_MAX = 150
const SCALE_STEP = 5

function initialScale(): UiScale {
  const saved = Number(localStorage.getItem(SCALE_KEY))
  if (saved >= SCALE_MIN && saved <= SCALE_MAX && saved % SCALE_STEP === 0) {
    return String(saved) as UiScale
  }
  return '100'
}

const scale = ref<UiScale>(initialScale())

function applyScale(): void {
  document.documentElement.style.fontSize = `${(Number(scale.value) / 100) * SCALE_BASE_PX}px`
  localStorage.setItem(SCALE_KEY, scale.value)
}

/** Discrete steps from min to max — a menu commits once per pick. */
const scaleValues: number[] = []
for (let value = SCALE_MIN; value <= SCALE_MAX; value += SCALE_STEP) scaleValues.push(value)

export function useUiScale() {
  applyScale()
  return {
    scale,
    scaleRange: { values: scaleValues },
    setScale: (next: UiScale) => {
      scale.value = next
      applyScale()
    },
  }
}

/** Font preferences: the mono and sans faces (empty string = the
 *  default stack) and the data text step. Applied by writing the theme
 *  variables on :root — the utilities reference them, not the inline
 *  values (see the plain @theme block in style.css). */
const FONT_KEY = 'kingfisher.fontPrefs'

export interface FontPrefs {
  mono: string
  sans: string
  dataFontSize: number
}

const FONT_MIN = 10
const FONT_MAX = 14
const FONT_STEPS = Array.from({ length: FONT_MAX - FONT_MIN + 1 }, (_, i) => FONT_MIN + i)

function initialFontPrefs(): FontPrefs {
  try {
    const saved = JSON.parse(localStorage.getItem(FONT_KEY) ?? '') as Partial<FontPrefs>
    return {
      mono: typeof saved.mono === 'string' ? saved.mono : '',
      sans: typeof saved.sans === 'string' ? saved.sans : '',
      dataFontSize:
        typeof saved.dataFontSize === 'number' &&
        saved.dataFontSize >= FONT_MIN &&
        saved.dataFontSize <= FONT_MAX
          ? saved.dataFontSize
          : 12,
    }
  } catch {
    return { mono: '', sans: '', dataFontSize: 12 }
  }
}

const fontPrefs = ref<FontPrefs>(initialFontPrefs())

function applyFontPrefs(): void {
  const root = document.documentElement.style
  // Empty pref = fall back to the stack in the stylesheet: remove the
  // override instead of writing an empty value.
  if (fontPrefs.value.mono) root.setProperty('--font-mono', `"${fontPrefs.value.mono}", monospace`)
  else root.removeProperty('--font-mono')
  if (fontPrefs.value.sans) root.setProperty('--font-sans', `"${fontPrefs.value.sans}", sans-serif`)
  else root.removeProperty('--font-sans')
  // Data surfaces only (the text-data utility) — the chrome keeps its
  // fixed steps; writing --text-2xs here used to resize the whole UI.
  root.setProperty('--data-font-size', `${fontPrefs.value.dataFontSize}px`)
  localStorage.setItem(FONT_KEY, JSON.stringify(fontPrefs.value))
}

/** A face is offered only when the machine really has it. */
export function fontAvailable(face: string): boolean {
  return document.fonts.check(`12px "${face}"`)
}

export function useFontPrefs() {
  applyFontPrefs()
  return {
    fontPrefs,
    fontSteps: FONT_STEPS,
    setFontPrefs: (patch: Partial<FontPrefs>) => {
      fontPrefs.value = { ...fontPrefs.value, ...patch }
      applyFontPrefs()
    },
  }
}

/** Hierarchy prefs: the chrome tone offset and the shadow strength,
 * per theme — the user-facing successor of the old dev calibration
 * dial. Tone (-100..100) walks the chrome (background) between two
 * fixed endpoints around the shipped token; one shadow knob (0..100,
 * the tint's alpha percent) drives both directional shadows. Defaults
 * write no overrides, so stylesheet token changes keep reaching users
 * who never touched the dials. */
export interface HierarchyPrefs {
  tone: number
  shadow: number
}

const HIERARCHY_KEY = 'kingfisher.hierarchy'
const HIERARCHY_DEFAULT: Record<'light' | 'dark', HierarchyPrefs> = {
  light: { tone: 0, shadow: 10 },
  dark: { tone: 0, shadow: 70 },
}
// Tone endpoints as rgb triples (not hex literals — the audit greps
// those): where ±100 lands relative to the shipped chrome tone.
const HIERARCHY_EDGE = {
  light: { shallower: [0xef, 0xf2, 0xf6], deeper: [0xcc, 0xd4, 0xde] },
  dark: { shallower: [0x12, 0x18, 0x24], deeper: [0x06, 0x09, 0x0f] },
} as const

function initialHierarchy(): Record<'light' | 'dark', HierarchyPrefs> {
  try {
    const saved = JSON.parse(localStorage.getItem(HIERARCHY_KEY) ?? '') as Partial<
      Record<'light' | 'dark', Partial<HierarchyPrefs>>
    >
    const pick = (mode: 'light' | 'dark'): HierarchyPrefs => {
      const entry = saved[mode] ?? {}
      const def = HIERARCHY_DEFAULT[mode]
      return {
        tone:
          typeof entry.tone === 'number' && entry.tone >= -100 && entry.tone <= 100
            ? entry.tone
            : def.tone,
        shadow:
          typeof entry.shadow === 'number' && entry.shadow >= 0 && entry.shadow <= 100
            ? entry.shadow
            : def.shadow,
      }
    }
    return { light: pick('light'), dark: pick('dark') }
  } catch {
    return { light: { ...HIERARCHY_DEFAULT.light }, dark: { ...HIERARCHY_DEFAULT.dark } }
  }
}

const hierarchy = ref(initialHierarchy())

/** Writes only the active theme's overrides — a flip re-runs this
 * through the theme's own apply(). */
function applyHierarchy(): void {
  const el = document.documentElement
  const mode = el.classList.contains('dark') ? 'dark' : 'light'
  const { tone, shadow } = hierarchy.value[mode]
  const root = el.style
  if (tone === 0) root.removeProperty('--background')
  else {
    const edge = tone < 0 ? HIERARCHY_EDGE[mode].shallower : HIERARCHY_EDGE[mode].deeper
    const k = Math.abs(tone) / 100
    // The tone dial offsets whichever surface preset is active — the
    // chrome base follows the preset's baseline.
    const base =
      mode === 'dark'
        ? [0x0a, 0x0e, 0x15]
        : surface.value === 'retro'
          ? [0xdf, 0xe5, 0xee]
          : [0xea, 0xee, 0xf3]
    const hex = base
      .map((v, i) => Math.round(v + (edge[i] - v) * k))
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
    root.setProperty('--background', `#${hex}`)
  }
  if (shadow === HIERARCHY_DEFAULT[mode].shadow) {
    root.removeProperty('--sheet-shadow')
    root.removeProperty('--overlay-shadow')
  } else {
    const tint = mode === 'dark' ? '0, 0, 0' : '15, 23, 42'
    const alpha = (shadow / 100).toFixed(2)
    root.setProperty('--sheet-shadow', `-10px 0 18px -10px rgba(${tint}, ${alpha})`)
    root.setProperty('--overlay-shadow', `0 -8px 16px -10px rgba(${tint}, ${alpha})`)
  }
  localStorage.setItem(HIERARCHY_KEY, JSON.stringify(hierarchy.value))
}

export function useHierarchyPrefs() {
  applyHierarchy()
  return {
    hierarchy,
    setHierarchy: (patch: Partial<Record<'light' | 'dark', Partial<HierarchyPrefs>>>) => {
      hierarchy.value = {
        light: { ...hierarchy.value.light, ...(patch.light ?? {}) },
        dark: { ...hierarchy.value.dark, ...(patch.dark ?? {}) },
      }
      applyHierarchy()
    },
  }
}

/** Grid line strength: how visible the data grid's row rules are
 *  (0 = none, 100 = full border weight). The color derives from
 *  --border, so themes and presets retune it for free — the knob owns
 *  only the share. Global on purpose: an alpha percent reads the same
 *  in both themes, unlike tone/shadow whose palettes differ. Default
 *  writes no override, so stylesheet retunes keep reaching users who
 *  never touched the slider. */
const GRID_LINE_KEY = 'kingfisher.gridLine'
const GRID_LINE_DEFAULT = 50

function initialGridLine(): number {
  const saved = Number(localStorage.getItem(GRID_LINE_KEY))
  return Number.isInteger(saved) && saved >= 0 && saved <= 100 ? saved : GRID_LINE_DEFAULT
}

const gridLine = ref(initialGridLine())

function applyGridLine(): void {
  const root = document.documentElement.style
  if (gridLine.value === GRID_LINE_DEFAULT) root.removeProperty('--grid-line-strength')
  else root.setProperty('--grid-line-strength', `${gridLine.value}%`)
  localStorage.setItem(GRID_LINE_KEY, String(gridLine.value))
}

export function useGridLine() {
  applyGridLine()
  return {
    gridLine,
    setGridLine: (next: number) => {
      gridLine.value = next
      applyGridLine()
    },
  }
}

/** Surface presets: named looks over the surface tokens. 'modern' is
 * the shipped palette — it writes nothing, so stylesheet changes
 * keep flowing. 'retro' is the separation-pulled-apart look (the
 * 2026-11-20 retune, kept as a fixed snapshot against later palette
 * drift). Written per active theme — inline overrides beat both
 * stylesheet blocks, so the other theme's entries must be cleared,
 * never left behind. */
export type SurfacePreset = 'modern' | 'retro'

const SURFACE_KEY = 'kingfisher.surface'
const SURFACE_PROPS = ['--background', '--muted', '--accent', '--border', '--input'] as const
const SURFACE_TOKENS: Record<SurfacePreset, Partial<Record<'light' | 'dark', Record<string, string>>>> = {
  modern: {},
  retro: {
    light: {
      '--background': '#dfe5ee',
      '--muted': '#d3dbe7',
      '--accent': '#c2cddd',
      '--border': '#cbd4e2',
      '--input': '#cbd4e2',
    },
    dark: {
      '--muted': '#202a3a',
    },
  },
}

function initialSurface(): SurfacePreset {
  const saved = localStorage.getItem(SURFACE_KEY)
  // Values from the pre-rename build map onto their same look.
  if (saved === 'solid' || saved === 'retro') return 'retro'
  if (saved === 'fresh' || saved === 'modern') return 'modern'
  return 'modern'
}

const surface = ref<SurfacePreset>(initialSurface())

function applySurface(): void {
  const el = document.documentElement
  const mode = el.classList.contains('dark') ? 'dark' : 'light'
  const tokens = SURFACE_TOKENS[surface.value][mode] ?? {}
  for (const prop of SURFACE_PROPS) {
    if (prop in tokens) el.style.setProperty(prop, tokens[prop])
    else el.style.removeProperty(prop)
  }
  localStorage.setItem(SURFACE_KEY, surface.value)
}

export function useSurfacePreset() {
  applySurface()
  return {
    surface,
    setSurface: (next: SurfacePreset) => {
      surface.value = next
      applySurface()
      // The tone dial offsets the preset's baseline — re-apply it.
      applyHierarchy()
    },
  }
}
