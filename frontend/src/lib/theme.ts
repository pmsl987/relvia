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

function resolved(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'system') return media.matches ? 'dark' : 'light'
  return mode
}

function apply(): void {
  document.documentElement.classList.toggle('dark', resolved(mode.value) === 'dark')
  localStorage.setItem(KEY, mode.value)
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

export function useUiScale() {
  applyScale()
  return {
    scale,
    scaleRange: { min: SCALE_MIN, max: SCALE_MAX, step: SCALE_STEP },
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
