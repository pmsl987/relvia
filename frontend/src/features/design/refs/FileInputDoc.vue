<script setup lang="ts">
/**
 * FileInput reference: the file row shared by the export destination
 * and the future import source.
 */
import { ref } from 'vue'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiFileInput from '@/components/ui/UiFileInput.vue'

const name = ref('demo_users_20261209_153000.csv')
const dir = ref('D:\\data')
const base = ref('demo_users_20261209_153000')
const fullPathText = ref('D:\\data\\demo_users.csv')
let changes = 0

function onChange(): void {
  changes++
  name.value = `picked_${changes}.csv`
  dir.value = changes % 2 === 0 ? 'D:\\data' : 'C:\\Users\\demo\\Documents'
}
</script>

<template>
  <DocShell
    name="File input"
    purpose="One row naming a file plus the action that changes it — the export destination today, the import source later. The dialog channel belongs to the caller."
  >
    <DocSection title="Chosen">
      <div class="max-w-md rounded border border-border px-3 py-2">
        <UiFileInput :name="name" :dir="dir" action-label="Change…" @change="onChange" />
      </div>
      <template #notes>
        The demo swaps among sample directories; the wired hosts open
        the Wails native save and open dialogs instead — OS windows,
        outside the webview-drawn-controls ban.
      </template>
    </DocSection>

    <DocSection title="Editable name">
      <div class="max-w-md rounded border border-border px-3 py-2">
        <UiFileInput
          v-model:name="base"
          dir="D:\data"
          editable
          suffix=".csv"
          action-label="Change…"
          @change="onChange"
        />
      </div>
      <template #notes>
        The export destination renames in place: the base is a field,
        the extension rides along as the muted suffix and always
        follows the format. The import source stays read-only.
      </template>
    </DocSection>

    <DocSection title="Full path">
      <div class="max-w-md rounded border border-border px-3 py-2">
        <UiFileInput
          :path="fullPathText"
          full-path
          action-label="Change…"
          @change="onChange"
          @update:path="fullPathText = $event"
        />
      </div>
      <template #notes>
        The export destination: directory and name read as one string
        — no second field to tell apart. The action swaps the
        directory and keeps the name, and renders only where a
        directory step exists (the browser names the attachment
        alone); the composing and splitting live with the host.
      </template>
    </DocSection>

    <DocSection title="Empty">
      <div class="max-w-md rounded border border-border px-3 py-2">
        <UiFileInput name="" dir="" placeholder="no file chosen" action-label="Choose…" />
      </div>
      <template #notes>
        The import source starts here. The empty state keeps the
        chosen state's line boxes — a host's geometry never depends on
        whether a file was chosen. Copy is caller-localized through
        the props.
      </template>
    </DocSection>
  </DocShell>
</template>
