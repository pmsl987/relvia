<script setup lang="ts">
/**
 * Settings dialog: theme mode (light/dark/system) and language. The
 * scope grows here as preferences accumulate (density, behavior).
 */
import { useI18n } from 'vue-i18n'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import { setLocale } from '@/lib/i18n'
import { useTheme, type ThemeMode } from '@/lib/theme'

const emit = defineEmits<{ close: [] }>()

const { t, locale } = useI18n()
const { mode, setMode } = useTheme()

const themeModes: { value: ThemeMode; label: string }[] = [
  { value: 'system', label: t('settings.themeSystem') },
  { value: 'light', label: t('settings.themeLight') },
  { value: 'dark', label: t('settings.themeDark') },
]
</script>

<template>
  <UiDialog :title="t('settings.title')" @close="emit('close')">
    <div class="space-y-4">
      <div>
        <p class="mb-1.5 text-xs text-muted-foreground">{{ t('settings.theme') }}</p>
        <div class="flex gap-1">
          <UiButton
            v-for="item in themeModes"
            :key="item.value"
            size="sm"
            :variant="mode === item.value ? 'primary' : 'default'"
            @click="setMode(item.value)"
          >
            {{ item.label }}
          </UiButton>
        </div>
      </div>
      <div>
        <p class="mb-1.5 text-xs text-muted-foreground">{{ t('settings.language') }}</p>
        <div class="flex gap-1">
          <UiButton
            size="sm"
            :variant="locale === 'zh' ? 'primary' : 'default'"
            @click="setLocale('zh')"
          >
            中文
          </UiButton>
          <UiButton
            size="sm"
            :variant="locale === 'en' ? 'primary' : 'default'"
            @click="setLocale('en')"
          >
            English
          </UiButton>
        </div>
      </div>
    </div>
  </UiDialog>
</template>
