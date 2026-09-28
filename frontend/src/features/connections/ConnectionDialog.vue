<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RpcError } from '@/api/rpc'
import { rpcErrorMessage } from '@/lib/errors'
import { saveConnection, type ConnConfig, type ConnectionForm } from './connection'

const props = defineProps<{ editing: ConnConfig | null }>()
const emit = defineEmits<{ close: []; saved: [] }>()

const { t } = useI18n()

const emptyForm = (): ConnectionForm => ({
  id: '',
  name: '',
  driver: 'mysql',
  host: '127.0.0.1',
  port: 3306,
  user: 'root',
  password: '',
  database: '',
})

const form = ref<ConnectionForm>(emptyForm())
const saving = ref(false)
const saveError = ref('')

watch(
  () => props.editing,
  (editing) => {
    saveError.value = ''
    if (editing) {
      form.value = { ...emptyForm(), ...editing, password: '' }
    } else {
      form.value = emptyForm()
    }
  },
  { immediate: true },
)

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
  <div class="fixed inset-0 z-50 flex items-center justify-center">
    <div class="absolute inset-0 bg-black/40" @click="emit('close')" />
    <div class="relative w-[26rem] rounded-lg border border-border bg-card p-5 shadow-2">
      <h2 class="mb-4 text-base font-semibold">
        {{ editing ? t('connections.editTitle') : t('connections.newTitle') }}
      </h2>

      <form class="space-y-3" @submit.prevent="submit">
        <label class="block">
          <span class="mb-1 block text-xs text-muted-foreground">{{ t('connections.name') }}</span>
          <input
            v-model="form.name"
            class="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none focus:border-ring"
            required
          />
        </label>

        <div class="grid grid-cols-3 gap-3">
          <label class="col-span-2 block">
            <span class="mb-1 block text-xs text-muted-foreground">{{ t('connections.host') }}</span>
            <input
              v-model="form.host"
              class="w-full rounded-md border border-input bg-background px-2 py-1.5 font-mono text-sm outline-none focus:border-ring"
              required
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-xs text-muted-foreground">{{ t('connections.port') }}</span>
            <input
              v-model.number="form.port"
              type="number"
              min="1"
              max="65535"
              class="w-full rounded-md border border-input bg-background px-2 py-1.5 font-mono text-sm outline-none focus:border-ring"
              required
            />
          </label>
        </div>

        <div class="grid grid-cols-2 gap-3">
          <label class="block">
            <span class="mb-1 block text-xs text-muted-foreground">{{ t('connections.user') }}</span>
            <input
              v-model="form.user"
              class="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none focus:border-ring"
              required
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-xs text-muted-foreground">
              {{ t('connections.database') }}
            </span>
            <input
              v-model="form.database"
              class="w-full rounded-md border border-input bg-background px-2 py-1.5 font-mono text-sm outline-none focus:border-ring"
            />
          </label>
        </div>

        <label class="block">
          <span class="mb-1 block text-xs text-muted-foreground">{{ t('connections.password') }}</span>
          <input
            v-model="form.password"
            type="password"
            :placeholder="editing ? t('connections.passwordKeep') : ''"
            class="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none focus:border-ring"
          />
        </label>

        <p v-if="saveError" class="text-xs text-error">{{ saveError }}</p>

        <div class="flex justify-end gap-2 pt-1">
          <button
            type="button"
            class="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-accent"
            @click="emit('close')"
          >
            {{ t('connections.cancel') }}
          </button>
          <button
            type="submit"
            :disabled="saving"
            class="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {{ saving ? t('connections.saving') : t('connections.save') }}
          </button>
        </div>
      </form>
    </div>
  </div>
</template>
