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
  state: (): PersistedState => loadPersisted(),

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

    /** Open a table tab (or activate it when already open). */
    openTable(connectionId: string, schema: string, table: string): void {
      const id = `${connectionId}:${schema}.${table}`
      const existing = this.tabs.find((tab) => tab.id === id)
      if (!existing) {
        this.tabs.push({ id, connectionId, schema, table })
      }
      this.activeTabId = id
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
