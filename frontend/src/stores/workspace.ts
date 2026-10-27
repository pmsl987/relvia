/**
 * Workspace state: open table tabs and the (future) pane layout.
 * Persisted to localStorage so a restart restores the working set.
 */
import { defineStore } from 'pinia'

export interface TableTab {
  id: string // connectionId: schema.table
  connectionId: string
  schema: string
  table: string
}

/** The row clicked in the active tab — the source of cross-table
 *  highlighting: related tabs highlight rows whose edge column value
 *  matches one of these values. */
export interface RowSelection {
  connId: string
  schema: string
  table: string
  rowIndex: number
  values: Record<string, string>
}

const STORAGE_KEY = 'kingfisher.workspace'

interface PersistedState {
  tabs: TableTab[]
  activeTabId: string
  sidebarWidth: number
}

function loadPersisted(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) throw new Error('empty')
    return JSON.parse(raw) as PersistedState
  } catch {
    return { tabs: [], activeTabId: '', sidebarWidth: 240 }
  }
}

export const useWorkspaceStore = defineStore('workspace', {
  state: (): PersistedState & {
    rowSelection: RowSelection | null
    navigationStack: string[]
    tabFilters: Record<string, string>
  } => ({
    ...loadPersisted(),
    rowSelection: null, // transient — never persisted
    navigationStack: [], // tab back-history for the mouse back button
    tabFilters: {}, // jump-injected filters, one-shot per tab
  }),

  getters: {
    activeTab(state): TableTab | undefined {
      return state.tabs.find((tab) => tab.id === state.activeTabId)
    },
  },

  actions: {
    persist(): void {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          tabs: this.tabs,
          activeTabId: this.activeTabId,
          sidebarWidth: this.sidebarWidth,
        }),
      )
    },

    /** Activate a tab, recording the previous one for back navigation. */
    activateTab(tabId: string): void {
      if (tabId === this.activeTabId) return
      if (this.activeTabId) this.navigationStack.push(this.activeTabId)
      this.activeTabId = tabId
      this.persist() // without this, a reload restores a stale active tab
    },

    /** Mouse-back navigation: pop the tab history. Returns the tab to
     *  activate, or null when there is nowhere to go back to. */
    backTab(): string | null {
      while (this.navigationStack.length > 0) {
        const candidate = this.navigationStack.pop() as string
        if (this.tabs.some((tab) => tab.id === candidate)) return candidate
      }
      return null
    },

    /** One-shot WHERE text for a tab (endpoint jump): consumed by the
     *  tab on arrival and replaced wholesale. */
    setTabFilter(tabId: string, whereText: string): void {
      this.tabFilters[tabId] = whereText
    },

    clearTabFilter(tabId: string): void {
      delete this.tabFilters[tabId]
    },

    setRowSelection(selection: RowSelection): void {
      this.rowSelection = selection
    },

    clearRowSelection(): void {
      this.rowSelection = null
    },

    /** Open a table tab (or activate it when already open). */
    openTable(connectionId: string, schema: string, table: string): void {
      const id = `${connectionId}:${schema}.${table}`
      const existing = this.tabs.find((tab) => tab.id === id)
      if (!existing) {
        this.tabs.push({ id, connectionId, schema, table })
      }
      this.activateTab(id)
      this.persist()
    },

    closeTab(id: string): void {
      const index = this.tabs.findIndex((tab) => tab.id === id)
      if (index < 0) return
      this.tabs.splice(index, 1)
      if (this.activeTabId === id) {
        const next = this.tabs[Math.min(index, this.tabs.length - 1)]
        this.activeTabId = next?.id ?? ''
      }
      this.persist()
    },

    /** Clamp the sidebar width without persisting — the drag loop calls
     *  this every frame; persistence happens once on drag end. */
    setSidebarWidth(width: number): void {
      this.sidebarWidth = Math.min(400, Math.max(180, width))
    },
  },
})
