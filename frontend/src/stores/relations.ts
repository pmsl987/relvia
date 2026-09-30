/**
 * Relations-config state shared between the shell sidebar (source tree)
 * and the relations view: schema scope, shown tables, and loaded metadata.
 */
import { defineStore } from 'pinia'
import type { MetaTable } from '@/features/relations/relationTypes'

export const useRelationsStore = defineStore('relations', {
  state: () => ({
    selectedSchema: '',
    shownTableNames: [] as string[],
    // Metadata loaded by RelationsView, read by the shell sidebar.
    schemas: [] as string[],
    tables: [] as MetaTable[],
    connectionName: '',
    metadataLoading: true,
  }),

  actions: {
    toggleTableShown(tableName: string): void {
      const index = this.shownTableNames.indexOf(tableName)
      if (index >= 0) this.shownTableNames.splice(index, 1)
      else this.shownTableNames.push(tableName)
    },
  },
})
