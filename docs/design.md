# Design System

The single source of truth for values is `frontend/src/style.css`; this
document is the readable specification (purpose, constraints, and the
decision path for new UI). The living reference of every component and
variant is the dev-only design-studio catalog page (`#/dev/design`). Violations of the
machine-checked rules fail CI via `npm run design:audit`.

## Layered structure

Styles are organized in five layers with decreasing freedom — each
layer up may use fewer style primitives than the one below:

| Layer | Responsibility | Freedom |
|---|---|---|
| 1. Token | Atomic values (color/size/space/radius/shadow) | Defined once in `style.css` |
| 2. Control primitives | Atomic controls with behavior (`components/ui/Ui*.vue`) | Token references only |
| 3. Pattern components | Recurring structures (popover menus, state panels) | Fixed structure, tokens below |
| 4. Feature components | Business components (data grid, editor, canvas) | Compose below; introduce no new style values |
| 5. Product shell | View and tab assembly | Layout only |

When building new UI, ask in order: is it layout? an existing
primitive (extend the primitive if a variant is missing — never style
at the usage site)? a recurring pattern (extract at the third
instance)? or feature-specific (then all values must come from tokens)?

## Colors

Semantic variables, one set per theme (light/dark):

| Variable | Light | Dark | Meaning | Not for |
|---|---|---|---|---|
| `--background` | `#f1f5f9` | `#0b1120` | Window chrome | Content surfaces |
| `--card` | `#ffffff` | `#151d2e` | Content surfaces (panels, dialogs) | — |
| `--popover` | `#ffffff` | `#151d2e` | Floating layers (menus, tooltips) | Flat surfaces |
| `--muted` | `#e9edf3` | `#182236` | Secondary bands | — |
| `--accent` | `#eef2f7` | `#1c283f` | Hover fill (inset shape) | Static backgrounds |
| `--border` | `#e7ebf1` | `#28364d` | Hairlines (prefer tonal separation) | Heavy borders |
| `--foreground` | `#0f172a` | `#e2e8f0` | Text on its surface | — |
| `--muted-foreground` | `#64748b` | `#94a3b8` | Secondary text, stats | — |
| `--primary` | `#2563eb` | `#2563eb` | Selection state, relation semantics (FK), primary action | Decoration, titles, icon tint |
| `--success` / `--warning` / `--error` / `--info` | `#10b981` / `#f59e0b` / `#ef4444` / `#3b82f6` | same | Status semantics | — |

Rules:
- Primary color is rationed to three uses: selection indication,
  relation semantics, primary actions. A budget cap is enforced by the
  audit script.
- Surfaces separate by tone, not borders; shadows mark honest layering
  only — floating layers, overlay docks, and the content sheet above
  the chrome.
- Syntax-highlighting and JSON-value colors live in `--syntax-*` /
  `--json-*` variables per theme; hardcoding a color anywhere fails
  the audit.
- Third-party component styles (e.g. the code editor's built-in theme)
  must be overridden onto these variables.

## Typography

| Token | px | Use |
|---|---|---|
| `text-4xs` | 9 | Badges |
| `text-3xs` | 10 | Status bars, stats, menu rows |
| `text-2xs` | 12 | Data rows, tree rows, dense panels |
| `text-xs` | 12 | Editor, compact form controls |
| `text-sm` | 14 | Form inputs, body text |

Arbitrary sizes (`text-[Npx]`) fail the audit. Two font stacks: sans
(UI) and mono (code and data values only — overlays and menus stay
sans). Data rows are 28px tall (`ROW_HEIGHT`).

English copy: Title Case for buttons, menu items, and dialog/window
titles; sentence case for full sentences (hints, toasts, confirm
bodies, placeholders); format identifiers stay lowercase (`csv`,
`json`, `xlsx`).

## Sizing and vertical rhythm

- One row heartbeat: **28px** — tab bars, menu bar, dock and section
  headers, filter bars, footers (`h-7`), and data rows all share it.
  Popover menu rows ride one step down (`py-1` with their `text-3xs`
  label ≈ 23px): they carry 10px text, and a full 28px row under it
  reads as padding, not rhythm.
- Controls inside a row may drop one notch to 24px (`h-6`) — one
  control family shares one tier. Window headers sit one step up at
  36px (`h-9`); nothing else between the steps.
- Icons match the text they accompany, never chosen independently:
  `size-3` with `text-xs` (the toolbar tier), `size-2.5` with the
  `text-3xs` menu rows, dense rows, and badges, `size-4` / `size-5`
  for state panels and headline marks.
- Density zones: the data grid is px-locked (row height and data font
  do not follow the UI zoom) while chrome is rem-based — do not mix
  units within a zone.

## Spacing

Semantic spacing (padding/margin/gap) uses only these steps:

| Step | px |
|---|---|
| 0.5 / 1 / 1.5 / 2 | 2 / 4 / 6 / 8 |
| 3 / 4 / 6 | 12 / 16 / 24 |

Off-step values fail the audit (functional reserves are whitelisted in
the audit script with their reason).

## Elevation (floating layers)

Elevation, radius, background, and shadow are **bound combinations**,
never chosen independently:

| Tier | Scenes | Card | Background | Shadow | Items |
|---|---|---|---|---|---|
| L1 light float | menus, dropdowns, completion, tooltips | `rounded-md` | `bg-popover/90` + `backdrop-blur-md` (translucency) | `shadow-2` | full-width rows at `rounded` (4px); the card's `p-1` provides the inset |
| L2 dialog | modal dialogs | `rounded-lg` | solid `bg-card` | `shadow-3` | free |
| Overlay dock | edge-attached overlay panels (value preview) | square | solid `bg-card` | `shadow-overlay` toward the content | — |
| Content sheet | the main content column above the chrome | square | solid | `shadow-sheet` toward the sidebar | — |
| Flat | everything else | controls `rounded-md` | solid | none — sibling panels never shadow each other | — |

Laws: a nested block's radius is always one step smaller than its
host (16 → 4); hover has exactly two shapes (full-width row for list
items, rounded square for icon buttons) tinted `bg-accent`; translucency
belongs to L1 only — dialogs are content surfaces and stay solid.

## Radius, shadows, icons

- Radius: `rounded` 4 (list rows, icon-button hovers, small marks) /
  `rounded-md` 8 (flat controls) / `rounded-lg` 16 (floating cards and
  dialogs).
- Shadows: `shadow-1` raised cards, `shadow-2` L1 floats, `shadow-3`
  dialogs, plus two directional tiers — `shadow-overlay` (overlay docks
  over content) and `shadow-sheet` (the content column over chrome, the
  only flat-plane shadow). Sibling flat panels have none.
- Icons: Lucide; tiers under "Sizing and vertical rhythm".
- Hover is always an inset block, never a full-width bar.

## Motion

Drag-to-reorder has two models, chosen by one question: does the host
render its own row DOM?

| Model | Scenes | Behavior |
|---|---|---|
| Ghost + placeholder + FLIP | Hosts that render their own rows (tab strips, panel row lists) | The grabbed row follows the pointer as a fixed ghost; the vacated slot holds a placeholder; siblings yield by flex order and slide via FLIP (WAAPI, 150ms ease — a mid-flight animation is replaced on each slot swap); release settles the ghost into its slot with a 150ms slide. |
| Grip highlight + seat-swap slide | Hosts reordering rows inside a virtual grid (rows render by slot: content swaps, the elements never move) | The grip stays highlighted through the drag and keeps a standing mark on rows whose seat moved; each reorder slides the displaced slots from the offset their new content just left — a slot-FLIP (fixed row heights make the offsets arithmetic; a mid-flight transform carries over as the row's residual, so rapid swaps glide instead of restarting); on release the landed row breathes once (the reveal flash). |

A new drag surface picks one of the two models — the 150ms/150ms pair,
the reveal-flash reuse, and the slot-FLIP settle are the standard; a
third model needs a design note first.

## Machine-checked invariants

`npm run design:audit` (runs in CI) enforces: zero arbitrary font
sizes, zero hardcoded colors, a primary-color budget, inset hover
shape, and step-only spacing.
