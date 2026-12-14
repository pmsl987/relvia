<script setup lang="ts">
/**
 * Schema tree form reference: one skeleton, three scenario snapshots —
 * resting, loading, searching. The rows reuse the real component's
 * classes so the two stay in sync by construction; the differences
 * between the snapshots ARE the behavior contract. The live tree over
 * real connections is the app's sidebar.
 */
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiDriverIcon from '@/components/ui/UiDriverIcon.vue'
import {
  ChevronRight,
  Database,
  GitBranch,
  KeyRound,
  Loader2,
  Network,
  Plus,
  Search,
  Settings2,
  Table as TableIcon,
  X,
} from 'lucide-vue-next'

const restingNotes = [
  'Row skeleton: h-6, gap-1, px-1.5, rounded; two 16px slots (chevron, icon) lead every row, so names align across levels',
  'Indent: one ml-4 (16px) per level — schema, table, column each step once',
  'Color says data-in-hand only: brand = connection open, green = list in hand (an empty list is still in hand), dim = not in hand, red = connection failure only',
  'Shape says the object (database / table icon); badges say attributes (V, PK, FK)',
]
const loadingNotes = [
  'Spinners live in the icon slot; the chevron stays and reads expanded while the child list is in flight',
  'A known-empty schema needs no spinner: green icon, no chevron glyph, slot reserved',
]
const searchingNotes = [
  'Scope = opened connections: no data, no match — unopened and failed connections dim like any non-hit',
  'The hit bolds, takes the selection, and the counter reports the walk position',
  'Loading rows dim too — in-flight data is not searchable yet',
]
</script>

<template>
  <DocShell
    name="Schema tree"
    purpose="One row skeleton, three scenario snapshots — resting, loading, searching. The differences between them are the behavior contract."
  >
    <DocSection title="Resting">
      <div class="flex max-w-md flex-col border border-border bg-card">
        <div class="flex h-7 shrink-0 items-center gap-1.5 px-2">
          <Search class="size-3 shrink-0 text-muted-foreground" />
          <div class="h-full min-w-0 flex-1 text-2xs leading-6 text-muted-foreground/60">Search</div>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Network class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Settings2 class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Plus class="size-3" />
          </span>
        </div>
        <div class="relative flex-1 overflow-auto p-1 text-2xs">
          <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
            <span class="flex size-4 shrink-0 items-center justify-center">
              <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
            </span>
            <UiDriverIcon driver="mysql" state="brand" class="size-4" />
            <span class="truncate font-medium">Local Dev</span>
            <span
              class="shrink-0 rounded-full bg-warning/12 px-1.5 py-px text-3xs font-medium text-warning-text"
            >
              Read only
            </span>
          </div>
          <div class="ml-4">
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="flex size-4 shrink-0 items-center justify-center">
                <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
              </span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate font-medium">shop</span>
            </div>
            <div class="ml-4">
              <div class="group flex h-6 w-full items-center gap-1 rounded bg-accent/80 px-1.5 text-left">
                <span class="flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
                </span>
                <TableIcon class="size-4 shrink-0 text-primary" />
                <span class="truncate">users</span>
                <span class="ml-auto flex shrink-0 items-center gap-1 text-3xs">
                  <span class="tabular-nums text-muted-foreground">1,234</span>
                </span>
              </div>
              <div class="ml-4">
                <div class="flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                  <span class="size-4 shrink-0"></span>
                  <span class="size-4 shrink-0"></span>
                  <span class="truncate font-semibold">id</span>
                  <span
                    class="inline-flex items-center gap-0.5 rounded bg-warning/12 px-1 text-3xs font-semibold text-warning-text"
                  >
                    <KeyRound class="size-2.5" />
                    PK
                  </span>
                  <span class="ml-auto shrink-0 text-3xs tabular-nums text-muted-foreground">int</span>
                </div>
                <div class="flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                  <span class="size-4 shrink-0"></span>
                  <span class="size-4 shrink-0"></span>
                  <span class="truncate">user_id</span>
                  <span
                    class="inline-flex items-center gap-0.5 rounded bg-info/12 px-1 text-3xs font-semibold text-info-text"
                  >
                    <GitBranch class="size-2.5" />
                    FK
                  </span>
                  <span class="ml-auto shrink-0 text-3xs tabular-nums text-muted-foreground">int</span>
                </div>
                <div class="flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                  <span class="size-4 shrink-0"></span>
                  <span class="size-4 shrink-0"></span>
                  <span class="truncate">created_at</span>
                  <span class="ml-auto shrink-0 text-3xs tabular-nums text-muted-foreground">datetime</span>
                </div>
              </div>
              <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                <span class="flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
                </span>
                <TableIcon class="size-4 shrink-0 text-primary" />
                <span class="truncate">v_sales</span>
                <span class="ml-auto flex shrink-0 items-center gap-1 text-3xs">
                  <span class="font-medium text-info-text">V</span>
                </span>
              </div>
              <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                <span class="flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
                </span>
                <TableIcon class="size-4 shrink-0 text-primary" />
                <span class="truncate">order_items</span>
              </div>
            </div>
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="size-4 shrink-0"></span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate font-medium">empty_db</span>
            </div>
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="flex size-4 shrink-0 items-center justify-center">
                <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
              </span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate text-muted-foreground">information_schema</span>
            </div>
          </div>
          <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
            <span class="flex size-4 shrink-0 items-center justify-center">
              <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
            </span>
            <UiDriverIcon driver="mysql" state="muted" class="size-4" />
            <span class="truncate font-medium">Warehouse</span>
          </div>
          <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
            <span class="flex size-4 shrink-0 items-center justify-center">
              <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
            </span>
            <UiDriverIcon driver="mysql" state="error" class="size-4" />
            <span class="truncate font-medium">Broken Host</span>
          </div>
        </div>
      </div>
      <template #notes>
        {{ restingNotes.join(' · ') }}
      </template>
    </DocSection>

    <DocSection title="Loading">
      <div class="flex max-w-md flex-col border border-border bg-card">
        <div class="flex h-7 shrink-0 items-center gap-1.5 px-2">
          <Search class="size-3 shrink-0 text-muted-foreground" />
          <div class="h-full min-w-0 flex-1 text-2xs leading-6 text-muted-foreground/60">Search</div>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Network class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Settings2 class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Plus class="size-3" />
          </span>
        </div>
        <div class="relative flex-1 overflow-auto p-1 text-2xs">
          <!-- a connection opening: the icon slot spins -->
          <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
            <span class="flex size-4 shrink-0 items-center justify-center">
              <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
            </span>
            <Loader2 class="size-4 shrink-0 animate-spin text-muted-foreground" />
            <span class="truncate font-medium">Replica</span>
          </div>
          <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
            <span class="flex size-4 shrink-0 items-center justify-center">
              <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
            </span>
            <UiDriverIcon driver="mysql" state="brand" class="size-4" />
            <span class="truncate font-medium">Local Dev</span>
          </div>
          <div class="ml-4">
            <!-- a schema list in flight -->
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="flex size-4 shrink-0 items-center justify-center">
                <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
              </span>
              <Loader2 class="size-4 shrink-0 animate-spin text-muted-foreground" />
              <span class="truncate font-medium">staging</span>
            </div>
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="flex size-4 shrink-0 items-center justify-center">
                <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
              </span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate font-medium">shop</span>
            </div>
            <div class="ml-4">
              <!-- columns in flight: spinner, no column rows yet -->
              <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                <span class="flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
                </span>
                <Loader2 class="size-4 shrink-0 animate-spin text-muted-foreground" />
                <span class="truncate">users</span>
              </div>
              <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                <span class="flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
                </span>
                <TableIcon class="size-4 shrink-0 text-primary" />
                <span class="truncate">v_sales</span>
                <span class="ml-auto flex shrink-0 items-center gap-1 text-3xs">
                  <span class="font-medium text-info-text">V</span>
                </span>
              </div>
              <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                <span class="flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
                </span>
                <TableIcon class="size-4 shrink-0 text-primary" />
                <span class="truncate">order_items</span>
              </div>
            </div>
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="size-4 shrink-0"></span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate font-medium">empty_db</span>
            </div>
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="flex size-4 shrink-0 items-center justify-center">
                <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
              </span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate text-muted-foreground">information_schema</span>
            </div>
          </div>
        </div>
      </div>
      <template #notes>
        {{ loadingNotes.join(' · ') }}
      </template>
    </DocSection>

    <DocSection title="Searching">
      <div class="flex max-w-md flex-col border border-border bg-card">
        <div class="flex h-7 shrink-0 items-center gap-1.5 px-2">
          <Search class="size-3 shrink-0 text-muted-foreground" />
          <div class="h-full min-w-0 flex-1 text-2xs leading-6 text-foreground">use</div>
          <span class="shrink-0 text-3xs tabular-nums text-muted-foreground">1/1</span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <X class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Network class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Settings2 class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Plus class="size-3" />
          </span>
        </div>
        <div class="relative flex-1 overflow-auto p-1 text-2xs">
          <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
            <span class="flex size-4 shrink-0 items-center justify-center">
              <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
            </span>
            <UiDriverIcon driver="mysql" state="brand" class="size-4" />
            <span class="truncate font-medium">Local Dev</span>
            <span
              class="shrink-0 rounded-full bg-warning/12 px-1.5 py-px text-3xs font-medium text-warning-text"
            >
              Read only
            </span>
          </div>
          <div class="ml-4">
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="flex size-4 shrink-0 items-center justify-center">
                <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
              </span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate font-medium">shop</span>
            </div>
            <div class="ml-4">
              <div class="group flex h-6 w-full items-center gap-1 rounded bg-accent/80 px-1.5 text-left">
                <span class="flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
                </span>
                <TableIcon class="size-4 shrink-0 text-primary" />
                <span class="truncate">
                  <span class="font-semibold">use</span>rs
                </span>
                <span class="ml-auto flex shrink-0 items-center gap-1 text-3xs">
                  <span class="tabular-nums text-muted-foreground">1,234</span>
                </span>
              </div>
              <div class="ml-4">
                <div class="flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                  <span class="size-4 shrink-0"></span>
                  <span class="size-4 shrink-0"></span>
                  <span class="truncate font-semibold">id</span>
                  <span
                    class="inline-flex items-center gap-0.5 rounded bg-warning/12 px-1 text-3xs font-semibold text-warning-text"
                  >
                    <KeyRound class="size-2.5" />
                    PK
                  </span>
                  <span class="ml-auto shrink-0 text-3xs tabular-nums text-muted-foreground">int</span>
                </div>
                <div class="flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                  <span class="size-4 shrink-0"></span>
                  <span class="size-4 shrink-0"></span>
                  <span class="truncate">user_id</span>
                  <span
                    class="inline-flex items-center gap-0.5 rounded bg-info/12 px-1 text-3xs font-semibold text-info-text"
                  >
                    <GitBranch class="size-2.5" />
                    FK
                  </span>
                  <span class="ml-auto shrink-0 text-3xs tabular-nums text-muted-foreground">int</span>
                </div>
                <div class="flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                  <span class="size-4 shrink-0"></span>
                  <span class="size-4 shrink-0"></span>
                  <span class="truncate">created_at</span>
                  <span class="ml-auto shrink-0 text-3xs tabular-nums text-muted-foreground">datetime</span>
                </div>
              </div>
              <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left opacity-50">
                <span class="flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
                </span>
                <TableIcon class="size-4 shrink-0 text-primary" />
                <span class="truncate">v_sales</span>
                <span class="ml-auto flex shrink-0 items-center gap-1 text-3xs">
                  <span class="font-medium text-info-text">V</span>
                </span>
              </div>
              <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left opacity-50">
                <span class="flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
                </span>
                <TableIcon class="size-4 shrink-0 text-primary" />
                <span class="truncate">order_items</span>
              </div>
            </div>
            <!-- a loading row dims with everything else -->
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left opacity-50">
              <span class="flex size-4 shrink-0 items-center justify-center">
                <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
              </span>
              <Loader2 class="size-4 shrink-0 animate-spin text-muted-foreground" />
              <span class="truncate font-medium">staging</span>
            </div>
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left opacity-50">
              <span class="size-4 shrink-0"></span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate font-medium">empty_db</span>
            </div>
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left opacity-50">
              <span class="flex size-4 shrink-0 items-center justify-center">
                <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
              </span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate text-muted-foreground">information_schema</span>
            </div>
          </div>
          <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left opacity-50">
            <span class="flex size-4 shrink-0 items-center justify-center">
              <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
            </span>
            <UiDriverIcon driver="mysql" state="muted" class="size-4" />
            <span class="truncate font-medium">Warehouse</span>
          </div>
          <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left opacity-50">
            <span class="flex size-4 shrink-0 items-center justify-center">
              <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
            </span>
            <UiDriverIcon driver="mysql" state="error" class="size-4" />
            <span class="truncate font-medium">Broken Host</span>
          </div>
        </div>
      </div>
      <template #notes>
        {{ searchingNotes.join(' · ') }}
      </template>
    </DocSection>
  </DocShell>
</template>
