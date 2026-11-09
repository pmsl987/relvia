<script setup lang="ts">
/**
 * Data-grid behavior settings: rows per load and the NULL rendering
 * contract. Writes through the settings store; both apply from the
 * next load/render on.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UiSelect from '@/components/ui/UiSelect.vue'
import { useSettingsStore, type NullStyle } from '@/stores/settings'

const { t } = useI18n()
const settings = useSettingsStore()

const pageSizeOptions = [200, 500, 1000].map((size) => ({
  value: String(size),
  label: String(size),
}))
const pageSize = computed({
  get: () => String(settings.pageSize),
  set: (value: string) => settings.setPageSize(Number(value)),
})

const nullStyles: { value: NullStyle; label: string }[] = [
  { value: 'italic-gray', label: t('settings.nullItalic') },
  { value: 'plain', label: t('settings.nullPlain') },
  { value: 'empty', label: t('settings.nullEmpty') },
]
const nullStyle = computed({
  get: () => settings.nullStyle,
  set: (value: string) => settings.setNullStyle(value as NullStyle),
})
</script>

<template>
  <div class="max-w-md space-y-5">
    <div>
      <p class="mb-1.5 text-xs text-muted-foreground">{{ t('settings.pageSize') }}</p>
      <UiSelect v-model="pageSize" :options="pageSizeOptions" compact class="w-32" />
      <p class="mt-1 text-3xs text-muted-foreground/70">
        {{ t('settings.pageSizeHint') }}
      </p>
    </div>
    <div>
      <p class="mb-1.5 text-xs text-muted-foreground">{{ t('settings.nullStyle') }}</p>
      <UiSelect v-model="nullStyle" :options="nullStyles" compact class="w-44" />
    </div>
  </div>
</template>
