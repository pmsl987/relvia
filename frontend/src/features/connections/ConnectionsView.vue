<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Database, Pencil, Plug, Plus, Trash2 } from 'lucide-vue-next'
import { RpcError } from '@/api/rpc'
import UiButton from '@/components/ui/UiButton.vue'
import { rpcErrorMessage } from '@/lib/errors'
import ConnectionDialog from './ConnectionDialog.vue'
import { deleteConnection, listConnections, testConnection, type ConnConfig } from '@/api/connection'

const { t } = useI18n()

const connections = ref<ConnConfig[]>([])
const loading = ref(true)
const loadError = ref('')

const dialogOpen = ref(false)
const editing = ref<ConnConfig | null>(null)

// Per-row transient state: test outcome, delete confirmation.
const testResult = ref<Record<string, { ok: boolean; text: string }>>({})
const confirmingDelete = ref<string | null>(null)
let confirmResetTimer = 0

async function load(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    connections.value = await listConnections()
  } catch (error) {
    loadError.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
  } finally {
    loading.value = false
  }
}

function openCreate(): void {
  editing.value = null
  dialogOpen.value = true
}

function openEdit(config: ConnConfig): void {
  editing.value = config
  dialogOpen.value = true
}

async function runTest(config: ConnConfig): Promise<void> {
  testResult.value[config.id] = { ok: true, text: t('connections.testing') }
  try {
    const result = await testConnection(config.id)
    testResult.value[config.id] = {
      ok: true,
      text: t('connections.testOk', { ms: result.latency_ms }),
    }
  } catch (error) {
    testResult.value[config.id] = {
      ok: false,
      text: error instanceof RpcError ? rpcErrorMessage(error) : String(error),
    }
  }
}

async function remove(config: ConnConfig): Promise<void> {
  if (confirmingDelete.value !== config.id) {
    confirmingDelete.value = config.id
    clearTimeout(confirmResetTimer)
    confirmResetTimer = window.setTimeout(() => (confirmingDelete.value = null), 3000)
    return
  }
  clearTimeout(confirmResetTimer)
  confirmingDelete.value = null
  try {
    await deleteConnection(config.id)
    await load()
  } catch (error) {
    loadError.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
  }
}

function onSaved(): void {
  dialogOpen.value = false
  void load()
}

onMounted(load)
</script>

<template>
  <div class="max-h-[70vh] overflow-auto p-1">
    <div class="mx-auto max-w-2xl">
      <div class="mb-2 flex items-center justify-between px-1">
        <span class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {{ t('connections.title') }}
        </span>
        <UiButton variant="primary" size="sm" @click="openCreate">
          <Plus class="size-3" />
          {{ t('connections.new') }}
        </UiButton>
      </div>

      <p v-if="loading" class="px-2 py-2 text-xs text-muted-foreground">
        {{ t('connections.loading') }}
      </p>
      <p v-else-if="loadError" class="px-2 py-2 text-xs text-error">{{ loadError }}</p>
      <p v-else-if="connections.length === 0" class="px-2 py-3 text-xs text-muted-foreground">
        {{ t('connections.empty') }}
      </p>

      <!-- one row per connection: identity left, hover-revealed actions right -->
      <div
        v-for="config in connections"
        :key="config.id"
        class="group flex items-center gap-3 rounded px-2 py-2 hover:bg-foreground/5"
      >
        <div
          class="flex size-7 shrink-0 items-center justify-center rounded bg-muted text-muted-foreground"
        >
          <Database class="size-4" />
        </div>
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            <span class="truncate text-sm font-medium">{{ config.name }}</span>
            <span
              v-if="config.readonly"
              class="shrink-0 rounded-full bg-warning/10 px-1.5 py-px text-4xs font-medium text-warning"
            >
              {{ t('connections.readonly') }}
            </span>
            <span
              v-if="testResult[config.id]"
              class="shrink-0 rounded-full px-1.5 py-px text-4xs font-medium"
              :class="testResult[config.id].ok ? 'bg-success/10 text-success' : 'bg-error/10 text-error'"
            >
              {{ testResult[config.id].text }}
            </span>
          </div>
          <div class="truncate font-mono text-3xs text-muted-foreground">
            {{ config.user }}@{{ config.host }}:{{ config.port }}
            <template v-if="config.database"> / {{ config.database }}</template>
          </div>
        </div>
        <div class="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
          <UiButton variant="ghost" size="sm" :title="t('connections.test')" @click="runTest(config)">
            <Plug class="size-3" />
          </UiButton>
          <UiButton variant="ghost" size="sm" :title="t('connections.edit')" @click="openEdit(config)">
            <Pencil class="size-3" />
          </UiButton>
          <UiButton
            :variant="confirmingDelete === config.id ? 'danger' : 'ghost'"
            size="sm"
            :title="
              confirmingDelete === config.id ? t('connections.confirmRemove') : t('connections.remove')
            "
            @click="remove(config)"
          >
            <Trash2 class="size-3" />
          </UiButton>
        </div>
      </div>
    </div>

    <ConnectionDialog
      v-if="dialogOpen"
      :editing="editing"
      @close="dialogOpen = false"
      @saved="onSaved"
    />
  </div>
</template>
