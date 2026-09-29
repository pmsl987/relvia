/**
 * Relations-config state shared between the shell sidebar (source tree)
 * and the relations view (canvas + list): one scope, one owner.
 */
import { defineStore } from 'pinia'

export const useRelationsStore = defineStore('relations', {
  state: () => ({
    selectedSchema: 'shop',
    shownTableNames: ['users', 'orders', 'payments', 'devices'] as string[],
  }),

  actions: {
    toggleTableShown(tableName: string): void {
      const index = this.shownTableNames.indexOf(tableName)
      if (index >= 0) this.shownTableNames.splice(index, 1)
      else this.shownTableNames.push(tableName)
    },
  },
})
