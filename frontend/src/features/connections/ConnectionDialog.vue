<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RpcError } from '@/api/rpc'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import { rpcErrorMessage } from '@/lib/errors'
import UiCheckbox from '@/components/ui/UiCheckbox.vue'
import {
  saveConnection,
  testConnectionForm,
  type ConnConfig,
  type ConnectionForm,
} from '@/api/connection'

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
  <UiDialog
    :title="editing?.id ? t('connections.editTitle') : t('connections.newTitle')"
    @close="emit('close')"
  >
    <form class="space-y-3" @submit.prevent="submit">
      <label class="block">
        <span class="mb-1 block text-xs text-muted-foreground">{{ t('connections.name') }}</span>
        <UiInput v-model="form.name" required />
      </label>

      <div class="grid grid-cols-3 gap-3">
        <label class="col-span-2 block">
          <span class="mb-1 block text-xs text-muted-foreground">{{ t('connections.host') }}</span>
          <UiInput v-model="form.host" mono required />
        </label>
        <label class="block">
          <span class="mb-1 block text-xs text-muted-foreground">{{ t('connections.port') }}</span>
          <UiInput v-model="form.port" type="number" mono required />
        </label>
      </div>

      <div class="grid grid-cols-2 gap-3">
        <label class="block">
          <span class="mb-1 block text-xs text-muted-foreground">{{ t('connections.user') }}</span>
          <UiInput v-model="form.user" required />
        </label>
        <label class="block">
          <span class="mb-1 block text-xs text-muted-foreground">
            {{ t('connections.database') }}
          </span>
          <UiInput v-model="form.database" mono />
        </label>
      </div>

      <label class="block">
        <span class="mb-1 block text-xs text-muted-foreground">{{
          t('connections.password')
        }}</span>
        <UiInput
          v-model="form.password"
          type="password"
          :placeholder="editing?.id ? t('connections.passwordKeep') : ''"
        />
      </label>

      <div class="flex items-center justify-between gap-3 pt-1">
        <UiCheckbox v-model="form.readonly">{{ t('connections.readonly') }}</UiCheckbox>
        <span class="text-2xs text-muted-foreground">{{ t('connections.readonlyHint') }}</span>
      </div>

      <p v-if="saveError" class="text-xs text-error">{{ saveError }}</p>
      <p
        v-if="testResult"
        class="text-xs"
        :class="testResult.ok ? 'text-success' : 'text-error'"
      >
        {{ testResult.text }}
      </p>

      <div class="flex justify-end gap-2 pt-1">
        <UiButton variant="default" @click="emit('close')">{{ t('connections.cancel') }}</UiButton>
        <UiButton variant="default" :disabled="testing" @click="runTest">
          {{ testing ? t('connections.testing') : t('connections.test') }}
        </UiButton>
        <UiButton variant="primary" type="submit" :disabled="saving">
          {{ saving ? t('connections.saving') : t('connections.save') }}
        </UiButton>
      </div>
    </form>
  </UiDialog>
</template>
