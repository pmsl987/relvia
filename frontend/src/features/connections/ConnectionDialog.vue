<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RpcError } from '@/api/rpc'
import UiDriverIcon from '@/components/ui/UiDriverIcon.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiWindow from '@/components/ui/UiWindow.vue'
import { rpcErrorMessage } from '@/lib/errors'
import UiCheckbox from '@/components/ui/UiCheckbox.vue'
import {
  saveConnection,
  testConnectionForm,
  type ConnConfig,
  type ConnectionForm,
} from '@/api/connection'

/** Supported database types — the form's left column. Switching a type
 *  resets the port to that type's default. */
const DRIVERS = [
  { value: 'mysql', label: 'MySQL', defaultPort: '3306' },
] as const

const props = defineProps<{ editing: ConnConfig | null }>()
const emit = defineEmits<{ close: []; saved: [] }>()

const { t } = useI18n()

const emptyForm = (): ConnectionForm => ({
  id: '',
  name: '',
  driver: 'mysql',
  host: '127.0.0.1',
  port: '3306',
  user: 'root',
  password: '',
  database: '',
  readonly: false,
})

const form = ref<ConnectionForm>(emptyForm())
const saving = ref(false)
const saveError = ref('')

// Probe state: cleared on any edit, so a result always describes the
// values currently on screen.
const testing = ref(false)
const testResult = ref<{ ok: boolean; text: string } | null>(null)

watch(
  () => props.editing,
  (editing) => {
    saveError.value = ''
    testResult.value = null
    form.value = editing
      ? {
          ...emptyForm(),
          ...editing,
          port: String(editing.port),
          password: '',
          readonly: editing.readonly ?? false,
        }
      : emptyForm()
  },
  { immediate: true },
)

watch(form, () => (testResult.value = null), { deep: true })

function selectDriver(driver: (typeof DRIVERS)[number]): void {
  if (form.value.driver === driver.value) return
  form.value.driver = driver.value
  form.value.port = driver.defaultPort
}

async function runTest(): Promise<void> {
  testing.value = true
  testResult.value = null
  try {
    const result = await testConnectionForm(form.value)
    testResult.value = { ok: true, text: t('connections.testOk', { ms: result.latency_ms }) }
  } catch (error) {
    testResult.value = {
      ok: false,
      text: error instanceof RpcError ? rpcErrorMessage(error) : String(error),
    }
  } finally {
    testing.value = false
  }
}

async function submit(): Promise<void> {
  saving.value = true
  saveError.value = ''
  try {
    await saveConnection(form.value)
    emit('saved')
  } catch (error) {
    saveError.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UiWindow
    :title="editing?.id ? t('connections.editTitle') : t('connections.newTitle')"
    class="w-[40rem]"
    @close="emit('close')"
  >
    <form class="flex min-h-0 flex-1 flex-col" @submit.prevent="submit">
      <div class="flex min-h-0 flex-1">
        <nav class="flex w-36 shrink-0 flex-col gap-0.5 border-r border-border p-1.5">
          <button
            v-for="driver in DRIVERS"
            :key="driver.value"
            type="button"
            class="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1.5 text-left text-xs"
            :class="
              form.driver === driver.value
                ? 'bg-accent font-medium text-foreground'
                : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
            "
            @click="selectDriver(driver)"
          >
            <UiDriverIcon :driver="driver.value" state="brand" class="size-4" />
            {{ driver.label }}
          </button>
        </nav>

        <div class="min-w-0 flex-1 space-y-3 overflow-auto p-4">
          <label class="block">
            <span class="mb-1 block text-xs text-muted-foreground">
              {{ t('connections.name') }}
            </span>
            <UiInput v-model="form.name" size="md" required />
          </label>

          <div class="grid grid-cols-3 gap-3">
            <label class="col-span-2 block">
              <span class="mb-1 block text-xs text-muted-foreground">
                {{ t('connections.host') }}
              </span>
              <UiInput v-model="form.host" size="md" mono required />
            </label>
            <label class="block">
              <span class="mb-1 block text-xs text-muted-foreground">
                {{ t('connections.port') }}
              </span>
              <UiInput v-model="form.port" size="md" type="number" mono required />
            </label>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <label class="block">
              <span class="mb-1 block text-xs text-muted-foreground">
                {{ t('connections.user') }}
              </span>
              <UiInput v-model="form.user" size="md" required />
            </label>
            <label class="block">
              <span class="mb-1 block text-xs text-muted-foreground">
                {{ t('connections.database') }}
              </span>
              <UiInput v-model="form.database" size="md" mono />
            </label>
          </div>

          <label class="block">
            <span class="mb-1 block text-xs text-muted-foreground">
              {{ t('connections.password') }}
            </span>
            <UiInput
              v-model="form.password"
              size="md"
              type="password"
              :placeholder="editing?.id ? t('connections.passwordKeep') : ''"
            />
          </label>

          <div class="flex items-center justify-between gap-3">
            <UiCheckbox v-model="form.readonly">{{ t('connections.readonly') }}</UiCheckbox>
            <span class="text-2xs text-muted-foreground">{{ t('connections.readonlyHint') }}</span>
          </div>

          <p v-if="saveError" class="text-xs text-error-text">{{ saveError }}</p>
        </div>
      </div>

      <div class="flex h-11 shrink-0 items-center justify-between gap-3 border-t border-border px-4">
        <div class="flex min-w-0 items-center gap-2">
          <UiButton variant="default" :disabled="testing" @click="runTest">
            {{ testing ? t('connections.testing') : t('connections.test') }}
          </UiButton>
          <span
            v-if="testResult"
            class="truncate text-xs"
            :class="testResult.ok ? 'text-success-text' : 'text-error-text'"
          >
            {{ testResult.text }}
          </span>
        </div>
        <div class="flex shrink-0 gap-2">
          <UiButton variant="default" @click="emit('close')">
            {{ t('connections.cancel') }}
          </UiButton>
          <UiButton variant="primary" type="submit" :disabled="saving">
            {{ saving ? t('connections.saving') : t('connections.save') }}
          </UiButton>
        </div>
      </div>
    </form>
  </UiWindow>
</template>
