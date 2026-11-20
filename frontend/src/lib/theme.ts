import { computed, ref } from 'vue'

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
  // A theme pack owns the dark class and the chrome while it is on;
  // the light/dark/system pick only rules under the default pack.
  const dark = pack.value === 'default' ? resolved(mode.value) === 'dark' : PACKS[pack.value].dark
  document.documentElement.classList.toggle('dark', dark)
  localStorage.setItem(KEY, mode.value)
  applyPack()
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

// v2 (2026-11-20): the calibration shipped into the stylesheet
// (style.css) and mirrored in HIERARCHY_DEFAULT below; the bump
// one-time-resets dial experiments saved under the old key.
const HIERARCHY_KEY = 'kingfisher.hierarchy.v2'
const HIERARCHY_DEFAULT: Record<'light' | 'dark', HierarchyPrefs> = {
  // shadow values mirror the shipped stylesheet alphas (percent), so
  // "default" still means "no override written".
  light: { tone: 0, shadow: 13 },
  dark: { tone: 0, shadow: 65 },
}
// Tone endpoints as rgb triples (not hex literals — the audit greps
// those): where ±100 lands relative to the shipped chrome tone.
const HIERARCHY_EDGE = {
  light: { shallower: [0xe9, 0xed, 0xf5], deeper: [0xcc, 0xd4, 0xde] },
  dark: { shallower: [0x1a, 0x24, 0x33], deeper: [0x06, 0x09, 0x0f] },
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
  // The tone dial works over any base. Under the default palette it
  // offsets the shipped endpoints from the active preset's baseline
  // (absolute math, unchanged). Over a pack it re-derives from the
  // style-layer base each run — never the live inline value, which
  // would compound the mix tick over tick (the gray-wash bug).
  if (pack.value === 'default') {
    if (tone === 0) {
      // Only clear when no style layer owns the background below —
      // retro writes its own in both modes, and a blind remove used
      // to wipe it.
      if (surface.value !== 'retro') root.removeProperty('--background')
    } else {
      const edge = tone < 0 ? HIERARCHY_EDGE[mode].shallower : HIERARCHY_EDGE[mode].deeper
      const k = Math.abs(tone) / 100
      // The tone dial offsets whichever surface preset is active — the
      // chrome base follows the preset's baseline.
      const base =
        mode === 'dark'
          ? surface.value === 'retro'
            ? [0x07, 0x0a, 0x10]
            : [0x0a, 0x0e, 0x15]
          : surface.value === 'retro'
            ? [0xdf, 0xe5, 0xee]
            : [0xe4, 0xe9, 0xf0]
      const hex = base
        .map((v, i) => Math.round(v + (edge[i] - v) * k))
        .map((v) => v.toString(16).padStart(2, '0'))
        .join('')
      root.setProperty('--background', `#${hex}`)
    }
  } else {
    const packBg = PACKS[pack.value].tokens['--background']
    if (packBg) {
      const retroBg = RETRO_DERIVE[mode]['--background']
      const base =
        surface.value === 'retro' && retroBg
          ? `color-mix(in oklab, ${packBg}, ${retroBg.anchor} ${retroBg.share}%)`
          : packBg
      if (tone === 0) {
        // Tone 0 restores the base — writing nothing would leave the
        // previous tick's wash behind.
        root.setProperty('--background', base)
      } else {
        // Shares of white/black at the full dial, back-solved from
        // the default endpoints' relative reach (light chrome darkens
        // harder, dark chrome lightens harder).
        const k = Math.abs(tone) / 100
        const reach = tone < 0 ? (mode === 'dark' ? 9 : 24) : mode === 'dark' ? 35 : 11
        const anchor = tone < 0 ? 'white' : 'black'
        const share = (reach * k).toFixed(1)
        root.setProperty('--background', `color-mix(in oklab, ${base}, ${anchor} ${share}%)`)
      }
    }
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
      '--background': '#070a10',
      '--muted': '#223046',
      '--accent': '#2a3c57',
      '--border': '#33455f',
      '--input': '#33455f',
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

/** How the retro style derives over a pack: per-token mix steps
 *  (anchor + share) back-solved from the shipped retro table over the
 *  default palette, symmetric in both modes — the chrome deepens,
 *  the bands and hairlines lift, the card stays put. Light rides a
 *  slate anchor (the shipped retro hue); dark mixes toward
 *  black/white so a pack's own hue survives the step. */
interface RetroStep {
  anchor: string
  share: number
}
const RETRO_DERIVE: Record<
  'light' | 'dark',
  Partial<Record<(typeof SURFACE_PROPS)[number], RetroStep>>
> = {
  light: {
    '--background': { anchor: '#94a3b8', share: 11 },
    '--muted': { anchor: '#94a3b8', share: 24 },
    '--accent': { anchor: '#94a3b8', share: 40 },
    '--border': { anchor: '#94a3b8', share: 30 },
    '--input': { anchor: '#94a3b8', share: 30 },
  },
  dark: {
    '--background': { anchor: 'black', share: 18 },
    '--muted': { anchor: 'white', share: 8 },
    '--accent': { anchor: 'white', share: 10 },
    '--border': { anchor: 'white', share: 10 },
    '--input': { anchor: 'white', share: 10 },
  },
}

function applySurface(): void {
  localStorage.setItem(SURFACE_KEY, surface.value)
  const el = document.documentElement
  const mode = el.classList.contains('dark') ? 'dark' : 'light'
  // The style is an axis over ANY theme: on the default palette it
  // swaps in the retro token snapshot; over a pack it re-derives the
  // same separation steps from the pack's own colors (applyPack just
  // wrote them — modern leaves them be, retro re-tunes the style
  // props on top).
  if (pack.value !== 'default') {
    if (surface.value !== 'retro') return
    const packTokens = PACKS[pack.value].tokens
    for (const prop of SURFACE_PROPS) {
      const step = RETRO_DERIVE[mode][prop]
      const base = packTokens[prop]
      if (step && base) {
        el.style.setProperty(prop, `color-mix(in oklab, ${base}, ${step.anchor} ${step.share}%)`)
      }
    }
    return
  }
  const tokens = SURFACE_TOKENS[surface.value][mode] ?? {}
  for (const prop of SURFACE_PROPS) {
    if (prop in tokens) el.style.setProperty(prop, tokens[prop])
    else el.style.removeProperty(prop)
  }
}

export function useSurfacePreset() {
  applySurface()
  return {
    surface,
    setSurface: (next: SurfacePreset) => {
      surface.value = next
      // The style rides whatever theme is on — the full apply()
      // repaints the stack (pack tokens first, then this layer).
      apply()
    },
  }
}

/** Theme packs: a named whole-app palette — chrome, primary, and the
 *  editor colors in one table (the IDEA-theme model). 'default' is
 *  the shipped look and writes nothing: the light/dark pick, surface
 *  preset, and tone dial all stay live. Every other pack brings its
 *  own brightness (it drives the dark class) and replaces the full
 *  token set while it is on; those default-look controls stand down
 *  until the pack is switched off. Palettes are the official ones
 *  (One Dark, Dracula, Solarized); where a scheme ships only editor
 *  colors (Monokai), the chrome steps are blends of its own grays.
 *  Semantic colors (success/warning/error/info) stay with the app —
 *  information coding must not shift under a palette swap. */
export type ThemePack =
  | 'default'
  | 'monokai'
  | 'oneDark'
  | 'dracula'
  | 'solarizedLight'
  | 'solarizedDark'

const PACK_KEY = 'kingfisher.themePack'

// The roles a pack may carry: the chrome + primary set plus the two
// editor palettes (SQL syntax, JSON preview).
const PACK_PROPS = [
  '--background',
  '--foreground',
  '--card',
  '--card-foreground',
  '--popover',
  '--popover-foreground',
  '--muted',
  '--muted-foreground',
  '--accent',
  '--accent-foreground',
  '--border',
  '--input',
  '--primary',
  '--primary-foreground',
  '--ring',
  '--syntax-keyword',
  '--syntax-string',
  '--syntax-number',
  '--syntax-comment',
  '--syntax-name',
  '--syntax-operator',
  '--json-string',
  '--json-number',
  '--json-boolean',
] as const

type PackToken = (typeof PACK_PROPS)[number]

interface PackDef {
  /** The pack's own brightness — it drives the .dark class. */
  dark: boolean
  tokens: Partial<Record<PackToken, string>>
}

const PACKS: Record<Exclude<ThemePack, 'default'>, PackDef> = {
  monokai: {
    dark: true,
    tokens: {
      '--background': '#1d1e1a',
      '--foreground': '#f8f8f2',
      '--card': '#272822',
      '--card-foreground': '#f8f8f2',
      '--popover': '#2b2c25',
      '--popover-foreground': '#f8f8f2',
      '--muted': '#3e3d32',
      '--muted-foreground': '#9a9a94',
      '--accent': '#49483e',
      '--accent-foreground': '#f8f8f2',
      '--border': '#434238',
      '--input': '#434238',
      // Green — the classic Monokai selection/highlight accent; the
      // icon pink lives on in the syntax roles.
      '--primary': '#a6e22e',
      '--primary-foreground': '#272822',
      '--ring': '#a6e22e',
      '--syntax-keyword': '#f92672',
      '--syntax-string': '#e6db74',
      '--syntax-number': '#ae81ff',
      '--syntax-comment': '#75715e',
      '--syntax-name': '#66d9ef',
      '--syntax-operator': '#f8f8f2',
      '--json-string': '#e6db74',
      '--json-number': '#ae81ff',
      '--json-boolean': '#f92672',
    },
  },
  oneDark: {
    dark: true,
    tokens: {
      '--background': '#21252b',
      '--foreground': '#abb2bf',
      '--card': '#282c34',
      '--card-foreground': '#abb2bf',
      '--popover': '#2c313a',
      '--popover-foreground': '#abb2bf',
      '--muted': '#2c313a',
      '--muted-foreground': '#828997',
      '--accent': '#3a3f4b',
      '--accent-foreground': '#abb2bf',
      '--border': '#3e4451',
      '--input': '#3e4451',
      '--primary': '#61afef',
      '--primary-foreground': '#282c34',
      '--ring': '#61afef',
      '--syntax-keyword': '#c678dd',
      '--syntax-string': '#98c379',
      '--syntax-number': '#d19a66',
      '--syntax-comment': '#5c6370',
      '--syntax-name': '#61afef',
      '--syntax-operator': '#56b6c2',
      '--json-string': '#98c379',
      '--json-number': '#d19a66',
      '--json-boolean': '#c678dd',
    },
  },
  dracula: {
    dark: true,
    tokens: {
      '--background': '#21222c',
      '--foreground': '#f8f8f2',
      '--card': '#282a36',
      '--card-foreground': '#f8f8f2',
      '--popover': '#282a36',
      '--popover-foreground': '#f8f8f2',
      '--muted': '#343746',
      '--muted-foreground': '#949cc0',
      '--accent': '#44475a',
      '--accent-foreground': '#f8f8f2',
      '--border': '#3a3d4c',
      '--input': '#3a3d4c',
      '--primary': '#bd93f9',
      '--primary-foreground': '#282a36',
      '--ring': '#bd93f9',
      '--syntax-keyword': '#ff79c6',
      '--syntax-string': '#f1fa8c',
      '--syntax-number': '#bd93f9',
      '--syntax-comment': '#6272a4',
      '--syntax-name': '#8be9fd',
      '--syntax-operator': '#f8f8f2',
      '--json-string': '#f1fa8c',
      '--json-number': '#bd93f9',
      '--json-boolean': '#ff79c6',
    },
  },
  solarizedLight: {
    dark: false,
    tokens: {
      // base2/base3 chrome-to-content, base01/base00 text steps; the
      // border/accent steps are blends of the two bases.
      '--background': '#eee8d5',
      '--foreground': '#586e75',
      '--card': '#fdf6e3',
      '--card-foreground': '#586e75',
      '--popover': '#fdf6e3',
      '--popover-foreground': '#586e75',
      '--muted': '#eee8d5',
      '--muted-foreground': '#657b83',
      '--accent': '#e8e2d1',
      '--accent-foreground': '#586e75',
      '--border': '#e0ddce',
      '--input': '#e0ddce',
      '--primary': '#268bd2',
      '--primary-foreground': '#fdf6e3',
      '--ring': '#268bd2',
      '--syntax-keyword': '#859900',
      '--syntax-string': '#2aa198',
      '--syntax-number': '#d33682',
      '--syntax-comment': '#93a1a1',
      '--syntax-name': '#268bd2',
      '--syntax-operator': '#657b83',
      '--json-string': '#2aa198',
      '--json-number': '#d33682',
      '--json-boolean': '#859900',
    },
  },
  solarizedDark: {
    dark: true,
    tokens: {
      // base03/base02 chrome-to-content; the band/border steps blend
      // base02 toward the blue accent.
      '--background': '#002b36',
      '--foreground': '#93a1a1',
      '--card': '#073642',
      '--card-foreground': '#93a1a1',
      '--popover': '#073642',
      '--popover-foreground': '#93a1a1',
      '--muted': '#0c4458',
      '--muted-foreground': '#657b83',
      '--accent': '#0f4c66',
      '--accent-foreground': '#93a1a1',
      '--border': '#0f4c66',
      '--input': '#0f4c66',
      '--primary': '#268bd2',
      '--primary-foreground': '#eee8d5',
      '--ring': '#268bd2',
      '--syntax-keyword': '#859900',
      '--syntax-string': '#2aa198',
      '--syntax-number': '#d33682',
      '--syntax-comment': '#586e75',
      '--syntax-name': '#268bd2',
      '--syntax-operator': '#839496',
      '--json-string': '#2aa198',
      '--json-number': '#d33682',
      '--json-boolean': '#859900',
    },
  },
}

function initialPack(): ThemePack {
  const saved = localStorage.getItem(PACK_KEY)
  return saved !== null && saved in PACKS ? (saved as Exclude<ThemePack, 'default'>) : 'default'
}

const pack = ref<ThemePack>(initialPack())

/** Writes the pack's tokens, or clears every one of them under the
 *  default pack so the stylesheet (and the default-look controls
 *  layered over it) owns the values again. */
function applyPack(): void {
  const root = document.documentElement.style
  const def = pack.value === 'default' ? undefined : PACKS[pack.value]
  for (const prop of PACK_PROPS) {
    const value = def?.tokens[prop]
    if (value) root.setProperty(prop, value)
    else root.removeProperty(prop)
  }
  localStorage.setItem(PACK_KEY, pack.value)
}

export function useThemePack() {
  return {
    pack,
    setPack: (next: ThemePack) => {
      pack.value = next
      apply()
    },
  }
}

/** The one theme pick every switcher shares (the settings menu, the
 *  menubar submenu, the command palette): the default palette's
 *  brightness picks and the packs form one namespace. Writing a pack
 *  switches to it; writing a brightness hands the chrome back to the
 *  default palette first. */
export const PACK_KEYS = Object.keys(PACKS) as Exclude<ThemePack, 'default'>[]

export type ThemeChoice = 'system' | 'light' | 'dark' | Exclude<ThemePack, 'default'>

export const themeChoice = computed<ThemeChoice>(() =>
  pack.value !== 'default' ? pack.value : mode.value,
)

export function isThemeChoice(key: string): key is ThemeChoice {
  return (
    key === 'system' || key === 'light' || key === 'dark' || (PACK_KEYS as string[]).includes(key)
  )
}

function isPackKey(key: string): key is Exclude<ThemePack, 'default'> {
  return (PACK_KEYS as string[]).includes(key)
}

export function setThemeChoice(choice: ThemeChoice): void {
  if (isPackKey(choice)) pack.value = choice
  else {
    pack.value = 'default'
    mode.value = choice
  }
  apply()
}
