<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RpcError } from '@/api/rpc'
import { rpcErrorMessage } from '@/lib/errors'
import ConnectionDialog from './ConnectionDialog.vue'
import {
  deleteConnection,
  listConnections,
  testConnection,
  type ConnConfig,
} from './connection'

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

onMounted(load)
</script>

<template>
  <main class="flex-1 overflow-auto px-6 py-4">
    <div class="mx-auto max-w-4xl">
      <div class="mb-4 flex items-center justify-between">
        <h1 class="text-lg font-semibold">{{ t('connections.title') }}</h1>
        <button
          class="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground hover:opacity-90"
          @click="openCreate"
        >
          {{ t('connections.new') }}
        </button>
      </div>

      <p v-if="loading" class="text-sm text-muted-foreground">{{ t('connections.loading') }}</p>
      <p v-else-if="loadError" class="text-sm text-error">{{ loadError }}</p>
      <p v-else-if="connections.length === 0" class="text-sm text-muted-foreground">
        {{ t('connections.empty') }}
      </p>

      <div
        v-else
        class="overflow-hidden rounded-md border border-border bg-card text-sm"
      >
        <table class="w-full text-left">
          <thead class="border-b border-border bg-muted/50 text-xs text-muted-foreground">
            <tr>
              <th class="px-3 py-2 font-medium">{{ t('connections.name') }}</th>
              <th class="px-3 py-2 font-medium">{{ t('connections.host') }}</th>
              <th class="px-3 py-2 font-medium">{{ t('connections.user') }}</th>
              <th class="px-3 py-2 font-medium">{{ t('connections.database') }}</th>
              <th class="px-3 py-2 font-medium">{{ t('connections.actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="config in connections"
              :key="config.id"
              class="border-b border-border/60 last:border-b-0 hover:bg-muted/30"
            >
              <td class="px-3 py-2">
                <div class="font-medium">{{ config.name }}</div>
                <div
                  v-if="testResult[config.id]"
                  class="text-xs"
                  :class="testResult[config.id].ok ? 'text-success' : 'text-error'"
                >
                  {{ testResult[config.id].text }}
                </div>
              </td>
              <td class="px-3 py-2 font-mono text-xs">{{ config.host }}:{{ config.port }}</td>
              <td class="px-3 py-2">{{ config.user }}</td>
              <td class="px-3 py-2 font-mono text-xs">{{ config.database }}</td>
              <td class="px-3 py-2">
                <div class="flex gap-2 text-xs">
                  <button class="text-primary hover:underline" @click="runTest(config)">
                    {{ t('connections.test') }}
                  </button>
                  <button class="hover:underline" @click="openEdit(config)">
                    {{ t('connections.edit') }}
                  </button>
                  <button
                    class="hover:underline"
                    :class="confirmingDelete === config.id ? 'text-error' : ''"
                    @click="remove(config)"
                  >
                    {{
                      confirmingDelete === config.id
                        ? t('connections.confirmRemove')
                        : t('connections.remove')
                    }}
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <ConnectionDialog
      v-if="dialogOpen"
      :editing="editing"
      @close="dialogOpen = false"
      @saved="dialogOpen = false; load()"
    />
  </main>
</template>
