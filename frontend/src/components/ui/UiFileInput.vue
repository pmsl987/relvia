<script setup lang="ts">
/**
 * FileInput: the row naming a file plus the action that changes it —
 * the anatomy of the native `<input type="file">` (action button +
 * file name + empty placeholder) at the app's row grammar. The
 * export destination uses it today; the import source is its second
 * consumer. The component renders name, directory, and the action
 * button only — it never opens a dialog itself, the channel belongs
 * to the caller (the wired hosts open the Wails native save/open
 * dialogs; the studio mocks them). Copy is caller-localized. The
 * empty state keeps the chosen state's line boxes, so a host's
 * geometry never depends on whether a file was chosen.
 *
 * `fullPath` swaps the anatomy to one field carrying the whole path:
 * directory and name read as a single string, so nothing competes
 * for what the row names. The value binding is `path`; composing and
 * splitting it is the host's job. Without it the directory rides as
 * a muted line above the name row, and `editable` turns that name
 * line into an inline field (the extension rides along as `suffix`).
 * The action renders only when a label is given — a host without a
 * directory step carries no button. `disabled` locks the row — a run
 * holds the export target while it writes.
 */
import { FolderOpen } from 'lucide-vue-next'
import UiButton from './UiButton.vue'

withDefaults(
  defineProps<{
    /** The file name; empty shows the placeholder. */
    name?: string
    /** The directory line under the name. */
    dir?: string
    /** The whole file path, in fullPath mode. */
    path?: string
    /** The name line's text while no file is chosen. */
    placeholder?: string
    /** The action button's label (Change… / Choose…). */
    actionLabel?: string
    /** The name line is an inline field emitting update:name. */
    editable?: boolean
    /** A muted suffix after the editable field (the extension). */
    suffix?: string
    /** One field carries the whole path, emitting update:path. */
    fullPath?: boolean
    /** The row locks: the field and the action stop taking input. */
    disabled?: boolean
  }>(),
  {
    name: '',
    dir: '',
    path: '',
    placeholder: '',
    actionLabel: '',
    editable: false,
    suffix: '',
    fullPath: false,
    disabled: false,
  },
)
const emit = defineEmits<{
  change: []
  'update:name': [value: string]
  'update:path': [value: string]
}>()
</script>

<template>
  <div class="flex shrink-0 flex-col gap-0.5" :class="disabled ? 'opacity-50' : ''">
    <template v-if="fullPath">
      <!-- One field carries the whole path: directory and name read
           as one string, the action swaps the directory and keeps
           the name. -->
      <div class="flex items-center gap-1">
        <FolderOpen class="size-3 shrink-0 text-muted-foreground" />
        <div
          class="flex h-5.5 min-w-0 flex-1 items-center rounded border border-input bg-card pl-1 focus-within:border-ring"
        >
          <input
            class="h-full min-w-0 flex-1 bg-transparent px-0.5 text-2xs text-foreground outline-none"
            :value="path"
            :disabled="disabled"
            spellcheck="false"
            @input="emit('update:path', ($event.target as HTMLInputElement).value)"
          />
        </div>
        <UiButton v-if="actionLabel" variant="ghost" size="sm" class="h-6" :disabled="disabled" @click="emit('change')">
          {{ actionLabel }}
        </UiButton>
      </div>
    </template>
    <template v-else>
      <!-- The directory rides above, the name row carries the icon,
           the field, and the action — so the button lines up with the
           input. -->
      <span class="truncate pl-4 text-3xs text-muted-foreground">{{ dir || ' ' }}</span>
      <div class="flex items-center gap-1">
        <FolderOpen class="size-3 shrink-0 text-muted-foreground" />
        <div
          v-if="editable"
          class="flex h-5.5 w-64 max-w-full shrink-0 items-center rounded border border-input bg-card pl-1 focus-within:border-ring"
        >
          <input
            class="h-full min-w-0 flex-1 bg-transparent px-0.5 text-2xs text-foreground outline-none"
            :value="name"
            :disabled="disabled"
            spellcheck="false"
            @input="emit('update:name', ($event.target as HTMLInputElement).value)"
          />
          <span v-if="suffix" class="shrink-0 pr-1 text-2xs text-muted-foreground">{{ suffix }}</span>
        </div>
        <span v-else class="min-w-0 flex-1 truncate text-2xs text-foreground">{{ name || placeholder || ' ' }}</span>
        <UiButton v-if="actionLabel" variant="ghost" size="sm" class="ml-auto h-6" :disabled="disabled" @click="emit('change')">
          {{ actionLabel }}
        </UiButton>
      </div>
    </template>
  </div>
</template>
