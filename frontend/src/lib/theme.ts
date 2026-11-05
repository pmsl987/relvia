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
