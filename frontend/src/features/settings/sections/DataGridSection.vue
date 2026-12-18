<script setup lang="ts">
/**
 * Data-grid presentation settings: rows per load, the NULL rendering
 * contract, the row-rule tint, and the zebra stripe. Behavior writes
 * through the settings store; the row lines come from the theme
 * variables (see useGridLine).
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UiButton from '@/components/ui/UiButton.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import UiSlider from '@/components/ui/UiSlider.vue'
import { useGridLine } from '@/lib/appearance'
import { useSettingsStore, type NullStyle } from '@/stores/settings'

const { t } = useI18n()
const settings = useSettingsStore()
const { gridLine, setGridLine } = useGridLine()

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

const gridLinePick = computed({
  get: () => gridLine.value,
  set: (value: number) => setGridLine(value),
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
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.gridLine') }}</p>
      <div class="flex items-center gap-3">
        <UiSlider v-model="gridLinePick" :min="0" :max="100" :step="5" class="w-40" />
        <span class="w-10 text-right font-mono text-2xs text-muted-foreground">
          {{ gridLine }}%
        </span>
      </div>
    </div>
    <!-- the stripe's on/off pair mirrors the language row's two-button
         pick — a boolean with a place to read the current state -->
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.rowStripe') }}</p>
      <div class="flex gap-1">
        <UiButton
          size="sm"
          :variant="!settings.rowStripe ? 'primary' : 'default'"
          @click="settings.setRowStripe(false)"
        >
          {{ t('settings.stripeOff') }}
        </UiButton>
        <UiButton
          size="sm"
          :variant="settings.rowStripe ? 'primary' : 'default'"
          @click="settings.setRowStripe(true)"
        >
          {{ t('settings.stripeOn') }}
        </UiButton>
      </div>
    </div>
  </div>
</template>
