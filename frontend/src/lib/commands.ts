/**
 * Menu registry: the single source the menubar renders and the command
 * palette flattens; a future shortcut-settings page would read it too.
 * Titles stay as i18n keys — every consumer renders in its own locale.
 */

export interface MenuAction {
  key: string
  shortcut?: string
  planned?: boolean
}

export interface Menu {
  key: string
  items: MenuAction[]
}

export const menus: Menu[] = [
  {
    key: 'file',
    items: [
      { key: 'newQuery', shortcut: 'Ctrl+T' },
      { key: 'newConnection' },
      { key: 'closeTab', shortcut: 'Ctrl+W', planned: true },
      { key: 'export', planned: true },
    ],
  },
  {
    key: 'view',
    items: [
      { key: 'themeLight' },
      { key: 'themeDark' },
      { key: 'themeSystem' },
      { key: 'relations' },
      { key: 'inspector' },
    ],
  },
  {
    key: 'tools',
    items: [
      { key: 'connections' },
      { key: 'relations' },
      { key: 'settings' },
      { key: 'commandPalette', shortcut: 'Shift Shift' },
    ],
  },
  {
    key: 'help',
    items: [
      { key: 'shortcuts', planned: true },
      { key: 'about', planned: true },
      // Dev-only reference page; the entry must not exist in prod
      // builds (the route is gated the same way in App.vue).
      ...(import.meta.env.DEV ? [{ key: 'designStudio' } satisfies MenuAction] : []),
    ],
  },
]

/** Flattened view for the command palette (group headers preserved). */
export interface PaletteCommand {
  id: string
  titleKey: string
  groupKey: string
  action: MenuAction
}

export function paletteCommands(): PaletteCommand[] {
  return menus.flatMap((menu) =>
    menu.items.map((action) => ({
      id: `${menu.key}.${action.key}`,
      titleKey: `menuItems.${menu.key}.${action.key}`,
      groupKey: `menu.${menu.key}`,
      action,
    })),
  )
}
