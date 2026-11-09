/**
 * App-wide behavior preferences. Consumers (table paging, the grid
 * renderer) read directly; the settings dialog is the only writer.
 * Persisted to localStorage.
 */
import { defineStore } from 'pinia'

export type NullStyle = 'italic-gray' | 'plain' | 'empty'

const STORAGE_KEY = 'kingfisher.settings'

const PAGE_SIZES = [200, 500, 1000] as const

interface PersistedState {
  /** Rows per load; the server clamps at MaxPageLimit (1000). */
  pageSize: number
  nullStyle: NullStyle
}

function defaults(): PersistedState {
  return { pageSize: 1000, nullStyle: 'italic-gray' }
}

function loadPersisted(): PersistedState {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '') as Partial<PersistedState>
    return {
      pageSize: PAGE_SIZES.includes(parsed.pageSize as (typeof PAGE_SIZES)[number])
        ? (parsed.pageSize as number)
        : 1000,
      nullStyle:
        parsed.nullStyle === 'plain' || parsed.nullStyle === 'empty'
          ? parsed.nullStyle
          : 'italic-gray',
    }
  } catch {
    return defaults()
  }
}

export const useSettingsStore = defineStore('settings', {
  state: (): PersistedState => loadPersisted(),

  actions: {
    persist(): void {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...this.$state }))
    },

    setPageSize(size: number): void {
      if (!PAGE_SIZES.includes(size as (typeof PAGE_SIZES)[number])) return
      this.pageSize = size
      this.persist()
    },

    setNullStyle(style: NullStyle): void {
      this.nullStyle = style
      this.persist()
    },
  },
})
