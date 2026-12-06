/**
 * App-wide behavior preferences. Consumers (table paging, the grid
 * renderer) read directly; the settings dialog and the grid's corner
 * menu write. Persisted to localStorage.
 */
import { defineStore } from 'pinia'

export type NullStyle = 'italic-gray' | 'plain' | 'empty'

const STORAGE_KEY = 'kingfisher.settings'

const PAGE_SIZES = [200, 500, 1000] as const

interface PersistedState {
  /** Rows per load; the server clamps at MaxPageLimit (1000). */
  pageSize: number
  nullStyle: NullStyle
  /** Zebra stripe on the grid's odd rows (a view-only pass, under the
   *  deleted/focused row states in rank). */
  rowStripe: boolean
  /** Row numbers in the grid's gutter. The gutter itself stays — it
   *  is the whole-row selection's handle; this only shows the count. */
  rowNumbers: boolean
  /** Grid header extra lines: the type and the comment, toggled apart. */
  headerTypes: boolean
  headerComments: boolean
}

function defaults(): PersistedState {
  return {
    pageSize: 1000,
    nullStyle: 'italic-gray',
    rowStripe: false,
    rowNumbers: false,
    headerTypes: true,
    headerComments: true,
  }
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
      rowStripe: typeof parsed.rowStripe === 'boolean' ? parsed.rowStripe : false,
      rowNumbers: typeof parsed.rowNumbers === 'boolean' ? parsed.rowNumbers : false,
      headerTypes: typeof parsed.headerTypes === 'boolean' ? parsed.headerTypes : true,
      headerComments: typeof parsed.headerComments === 'boolean' ? parsed.headerComments : true,
    }
  } catch {
    return defaults()
  }
}

export const useSettingsStore = defineStore('settings', {
  state: (): PersistedState => loadPersisted(),

  actions: {
    persist(): void {
      // Same guard as the workspace store: a failed write must not
      // break the action calling this.
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...this.$state }))
      } catch {
        // storage unavailable — the session state stands in
      }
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

    setRowStripe(show: boolean): void {
      this.rowStripe = show
      this.persist()
    },

    setRowNumbers(show: boolean): void {
      this.rowNumbers = show
      this.persist()
    },

    setHeaderTypes(show: boolean): void {
      this.headerTypes = show
      this.persist()
    },

    setHeaderComments(show: boolean): void {
      this.headerComments = show
      this.persist()
    },
  },
})
