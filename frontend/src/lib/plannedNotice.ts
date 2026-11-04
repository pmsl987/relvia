/**
 * Global "planned feature" notice: shells expose unimplemented actions,
 * and every such click surfaces one short-lived banner. Module-level
 * singleton — only one notice exists at a time.
 */
import { ref } from 'vue'
import { i18n } from '@/lib/i18n'

export const plannedNoticeVisible = ref(false)
export const plannedNoticeText = ref('')

let timer: number | undefined

export function showPlannedNotice(): void {
  plannedNoticeText.value = i18n.global.t('workspace.plannedFeature')
  plannedNoticeVisible.value = true
  window.clearTimeout(timer)
  timer = window.setTimeout(() => (plannedNoticeVisible.value = false), 2200)
}
