/** The shared menu-card surface: the 轻浮层 card chrome every Reka
 *  menu content carries (via as-child onto a wrapper div), so the ten
 *  menu callers cannot drift apart on the bound combo. z-50 is the
 *  float tier itself — the popper wrapper copies the content's
 *  computed z-index, and without it the sticky frozen columns (and
 *  any other tiered surface) paint over the menu. */
export const MENU_CARD_CLASS =
  'z-50 rounded-md border border-border bg-popover/90 p-1 text-3xs text-foreground shadow-2 backdrop-blur-md'
