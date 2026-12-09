<script setup lang="ts">
/**
 * FileInput: one row naming a file plus the action that changes it —
 * the anatomy of the native `<input type="file">` (action button +
 * file name + empty placeholder) at the app's row grammar. The
 * directory rides as a muted line above the name row; the icon, the
 * field, and the action share the name row so the button lines up
 * with the input. The export destination uses it today; the import
 * source is its second consumer. The component renders name,
 * directory, and the action button only — it never opens a dialog
 * itself, the channel belongs to the caller (the wired hosts open the
 * Wails native save/open dialogs; the studio mocks them). Copy is
 * caller-localized. The empty state keeps the chosen state's line
 * boxes, so a host's geometry never depends on whether a file was
 * chosen.
 *
 * `editable` turns the name line into an inline field (the export
 * renames in place, the extension rides along as `suffix`); the
 * import source stays read-only.
 */
import { FolderOpen } from 'lucide-vue-next'
import UiButton from './UiButton.vue'

withDefaults(
  defineProps<{
    /** The file name; empty shows the placeholder. */
    name?: string
    /** The directory line under the name. */
    dir?: string
    /** The name line's text while no file is chosen. */
    placeholder?: string
    /** The action button's label (Change… / Choose…). */
    actionLabel: string
    /** The name line is an inline field emitting update:name. */
    editable?: boolean
    /** A muted suffix after the editable field (the extension). */
    suffix?: string
  }>(),
  { name: '', dir: '', placeholder: '', editable: false, suffix: '' },
)
const emit = defineEmits<{ change: []; 'update:name': [value: string] }>()
</script>

<template>
  <!-- The directory rides above, the name row carries the icon, the
       field, and the action — so the button lines up with the input. -->
  <div class="flex shrink-0 flex-col gap-0.5">
    <span class="truncate pl-4 text-3xs text-muted-foreground">{{ dir || ' ' }}</span>
    <div class="flex items-center gap-1">
      <FolderOpen class="size-3 shrink-0 text-muted-foreground" />
      <div
        v-if="editable"
        class="flex h-5.5 w-64 max-w-full shrink-0 items-center rounded border border-input bg-card pl-1 focus-within:border-ring"
      >
        <input
          class="h-full min-w-0 flex-1 bg-transparent px-0.5 font-mono text-2xs text-foreground outline-none"
          :value="name"
          spellcheck="false"
          @input="emit('update:name', ($event.target as HTMLInputElement).value)"
        />
        <span v-if="suffix" class="shrink-0 pr-1 font-mono text-2xs text-muted-foreground">{{ suffix }}</span>
      </div>
      <span v-else class="min-w-0 flex-1 truncate font-mono text-2xs text-foreground">{{ name || placeholder || ' ' }}</span>
      <UiButton variant="ghost" size="sm" class="ml-auto h-6" @click="emit('change')">
        {{ actionLabel }}
      </UiButton>
    </div>
  </div>
</template>
