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
export type UiScale = '90' | '100' | '110' | '125'

const SCALE_KEY = 'kingfisher.uiScale'
const SCALE_BASE_PX = 16

function initialScale(): UiScale {
  const saved = localStorage.getItem(SCALE_KEY)
  if (saved === '90' || saved === '100' || saved === '110' || saved === '125') return saved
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
    setScale: (next: UiScale) => {
      scale.value = next
      applyScale()
    },
  }
}
