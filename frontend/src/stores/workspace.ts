/**
 * Workspace state: open tabs (table and query kinds) and the (future)
 * pane layout. Persisted to localStorage so a restart restores the
 * working set.
 */
import { defineStore } from 'pinia'

export interface TableTab {
  kind: 'table'
  id: string // connectionId: schema.table
  connectionId: string
  schema: string
  table: string
}

/** A free-form SQL editor tab; the schema is the execution context and
 *  can be switched in the tab itself. `sequence` numbers the title so
 *  parallel editors stay distinguishable. */
export interface QueryTab {
  kind: 'query'
  id: string
  sequence: number
  connectionId: string
  schema: string
}

/** The global ER canvas — a singleton tab (one canvas, any connections). */
export interface CanvasTab {
  kind: 'canvas'
  id: string
}

export type WorkspaceTab = TableTab | QueryTab | CanvasTab

const STORAGE_KEY = 'kingfisher.workspace'

interface PersistedState {
  tabs: WorkspaceTab[]
  activeTabId: string
  sidebarWidth: number
  /** Monotonic counter behind query-tab numbering (closing tabs never
   *  recycles a number in use). */
  querySequence: number
}

function loadPersisted(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) throw new Error('empty')
    const parsed = JSON.parse(raw) as Partial<PersistedState>
    // Tabs saved before the query kind existed carry no `kind`.
    const tabs = (parsed.tabs ?? []).map((tab) =>
      tab.kind === 'query' || tab.kind === 'canvas'
        ? tab
        : ({ ...tab, kind: 'table' } as TableTab),
    )
    return {
      tabs,
      activeTabId: parsed.activeTabId ?? '',
      sidebarWidth: parsed.sidebarWidth ?? 240,
      querySequence: parsed.querySequence ?? 0,
    }
  } catch {
    return { tabs: [], activeTabId: '', sidebarWidth: 240, querySequence: 0 }
  }
}

export const useWorkspaceStore = defineStore('workspace', {
  state: (): PersistedState & {
    navigationStack: string[]
    tabFilters: Record<string, string>
  } => ({
    ...loadPersisted(),
    navigationStack: [], // tab back-history for the mouse back button
    tabFilters: {}, // jump-injected filters, one-shot per tab
  }),

  getters: {
    activeTab(state): WorkspaceTab | undefined {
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
          querySequence: this.querySequence,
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

    /** Open a table tab (or activate it when already open). */
    openTable(connectionId: string, schema: string, table: string): void {
      const id = `${connectionId}:${schema}.${table}`
      const existing = this.tabs.find((tab) => tab.id === id)
      if (!existing) {
        this.tabs.push({ kind: 'table', id, connectionId, schema, table })
      }
      this.activateTab(id)
      this.persist()
    },

    /** Open a new query tab; every one is its own editor (no reuse). */
    openQuery(connectionId: string, schema: string): void {
      const id = `query:${crypto.randomUUID()}`
      this.querySequence++
      this.tabs.push({ kind: 'query', id, sequence: this.querySequence, connectionId, schema })
      this.activateTab(id)
      this.persist()
    },

    /** Open (or activate) the ER canvas tab — there is only one. */
    openCanvas(): void {
      if (!this.tabs.some((tab) => tab.kind === 'canvas')) {
        this.tabs.push({ kind: 'canvas', id: 'canvas' })
      }
      this.activateTab('canvas')
      this.persist()
    },

    /** Switch a query tab's execution context (connection or schema). */
    setQueryContext(tabId: string, connectionId: string, schema: string): void {
      const tab = this.tabs.find((entry) => entry.id === tabId)
      if (tab?.kind !== 'query') return
      tab.connectionId = connectionId
      tab.schema = schema
      this.persist()
    },

    /** Move a tab to the given slot (drag-to-sort); callers persist. */
    moveTab(id: string, index: number): void {
      const from = this.tabs.findIndex((tab) => tab.id === id)
      if (from < 0 || from === index) return
      const [moved] = this.tabs.splice(from, 1)
      this.tabs.splice(index > from ? index - 1 : index, 0, moved)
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
