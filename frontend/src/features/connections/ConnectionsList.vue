<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Pencil, Plug, Plus, Trash2 } from 'lucide-vue-next'
import { RpcError } from '@/api/rpc'
import UiButton from '@/components/ui/UiButton.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiDriverIcon from '@/components/ui/UiDriverIcon.vue'
import { rpcErrorMessage } from '@/lib/errors'
import { deleteConnection, listConnections, testConnection, type ConnConfig } from '@/api/connection'

const emit = defineEmits<{ create: []; edit: [config: ConnConfig] }>()

const { t } = useI18n()

const connections = ref<ConnConfig[]>([])
const loading = ref(true)
const loadError = ref('')

// Name or user@host:port substring filter.
const filter = ref('')

const filteredConnections = computed(() => {
  const keyword = filter.value.trim().toLowerCase()
  if (!keyword) return connections.value
  return connections.value.filter((config) => {
    const endpoint = `${config.user}@${config.host}:${config.port}`.toLowerCase()
    return config.name.toLowerCase().includes(keyword) || endpoint.includes(keyword)
  })
})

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
  emit('create')
}

function openEdit(config: ConnConfig): void {
  emit('edit', config)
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

onMounted(load)
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-auto p-1">
    <div class="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col">
      <div class="mb-2 flex items-center justify-between px-1">
        <UiButton variant="primary" size="sm" @click="openCreate">
          <Plus class="size-3" />
          {{ t('connections.new') }}
        </UiButton>
      </div>

      <UiInput v-model="filter" :placeholder="t('connections.filterPlaceholder')" />

      <p v-if="loading" class="px-2 py-2 text-xs text-muted-foreground">
        {{ t('connections.loading') }}
      </p>
      <p v-else-if="loadError" class="px-2 py-2 text-xs text-error-text">{{ loadError }}</p>
      <p v-else-if="filteredConnections.length === 0" class="px-2 py-3 text-xs text-muted-foreground">
        {{ filter ? t('connections.noMatch') : t('connections.empty') }}
      </p>

      <!-- one row per connection: identity left, hover-revealed actions right -->
      <div
        v-for="config in filteredConnections"
        :key="config.id"
        class="group flex items-center gap-3 rounded px-2 py-2 hover:bg-foreground/5"
      >
        <div
          class="flex size-7 shrink-0 items-center justify-center rounded bg-muted"
        >
          <UiDriverIcon :driver="config.driver" class="size-4" />
        </div>
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            <span class="truncate text-sm font-medium">{{ config.name }}</span>
            <span
              v-if="config.readonly"
              class="shrink-0 rounded-full bg-warning/10 px-1.5 py-px text-4xs font-medium text-warning-text"
            >
              {{ t('connections.readonly') }}
            </span>
            <span
              v-if="testResult[config.id]"
              class="shrink-0 rounded-full px-1.5 py-px text-4xs font-medium"
              :class="testResult[config.id].ok ? 'bg-success/10 text-success-text' : 'bg-error/10 text-error-text'"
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

      <!-- spacer keeps the content column top-aligned when the list is short -->
      <div class="min-h-4 flex-1"></div>
    </div>
  </div>
</template>
