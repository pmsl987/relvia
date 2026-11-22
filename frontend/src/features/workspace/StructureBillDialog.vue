<script setup lang="ts">
/**
 * The structure editor's bill: every statement the draft would run,
 * each with its tier badge and precheck reads, the worst-tier summary,
 * the implicit-commit notice, and — when the worst tier loses data —
 * the type-the-table-name ritual that unlocks Apply. Apply runs the
 * statements (stoppable); the run's report then grades every statement
 * applied / failed / skipped, the failed one carrying its reason. A
 * pure reader — the host owns the plan, the run, and the reload.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import type { StructureApplyResult, StructurePlan, StructureTier } from '@/api/structure'
import type { StructureTab } from '@/stores/workspace'

const props = defineProps<{
  tab: StructureTab
  plan: StructurePlan
  applying: boolean
  result: StructureApplyResult | null
  error: string
}>()

const emit = defineEmits<{ close: []; apply: []; cancel: [] }>()

const { t } = useI18n()

const worst = computed<StructureTier>(() =>
  props.plan.statements.some((statement) => statement.tier === 'data_loss')
    ? 'data_loss'
    : props.plan.statements.some((statement) => statement.tier === 'rebuild')
      ? 'rebuild'
      : 'instant',
)

/** The tier vocabulary rides the consequence colors, not primaries:
 *  warning reads as cost, error as loss, muted as metadata-only. */
const tierClass: Record<StructureTier, string> = {
  instant: 'bg-foreground/5 text-muted-foreground',
  rebuild: 'bg-warning/15 text-warning-text',
  data_loss: 'bg-error/15 text-error-text',
}

const statusClass: Record<string, string> = {
  applied: 'text-foreground',
  failed: 'text-error-text',
  skipped: 'text-muted-foreground',
}

// --- the data-loss ritual --------------------------------------------

/** Apply stays locked until the typed name matches the table being
 *  altered — the ceremony the irreversible tier demands. */
const ritualName = ref('')
const ritualPassed = computed(
  () => worst.value !== 'data_loss' || ritualName.value === props.tab.table,
)
watch(() => props.plan, () => {
  ritualName.value = ''
})

const phase = computed(() => (props.result !== null ? 'report' : props.applying ? 'running' : 'review'))

/** A precheck line names its own risk — the two kinds are different
 * facts (rows too long for the new width vs rows holding NULL). */
function precheckText(precheck: { kind: string; count: number }): string {
  const rows = precheck.count.toLocaleString()
  return precheck.kind === 'null_rows'
    ? t('structure.bill.precheckNullRows', { rows })
    : t('structure.bill.precheckOverWidth', { rows })
}
</script>

<template>
  <UiDialog
    :title="t('structure.bill.title')"
    size="lg"
    :dismissable="!applying"
    @close="!applying && emit('close')"
  >
    <div class="flex flex-col gap-3">
      <p v-if="phase === 'review'" class="text-xs">
        {{
          t('structure.bill.summary', {
            count: plan.statements.length,
            tier: t(`structure.bill.tier.${worst}`),
          })
        }}
      </p>
      <p v-else-if="phase === 'running'" class="text-xs">
        {{ t('structure.bill.applying') }}
      </p>
      <p v-else class="text-xs">
        {{ t('structure.bill.reportTitle', { applied: result!.applied, count: plan.statements.length }) }}
      </p>

      <div class="max-h-64 overflow-auto rounded border border-border">
        <div
          v-for="(statement, i) in plan.statements"
          :key="i"
          class="flex flex-col gap-1 border-b border-border/60 px-2 py-1.5 last:border-b-0"
        >
          <div class="flex items-start gap-2">
            <template v-if="phase === 'report' && result!.statuses[i]">
              <span
                class="mt-0.5 shrink-0 rounded px-1 text-4xs font-semibold"
                :class="statusClass[result!.statuses[i].status]"
              >
                {{ t(`structure.bill.status.${result!.statuses[i].status}`) }}
              </span>
            </template>
            <template v-else>
              <span
                class="mt-0.5 shrink-0 rounded px-1 text-4xs font-semibold"
                :class="tierClass[statement.tier]"
              >
                {{ t(`structure.bill.tier.${statement.tier}`) }}
              </span>
            </template>
            <!-- plain mono text, not the highlighted reader: a bill
                 wraps instead of scrolling sideways — every statement
                 reads whole at dialog width -->
            <span class="min-w-0 flex-1 break-all font-mono text-data leading-relaxed">
              {{ statement.sql }}
            </span>
          </div>
          <p
            v-for="(precheck, j) in statement.prechecks ?? []"
            :key="j"
            class="pl-6 text-2xs text-warning-text"
          >
            {{ precheckText(precheck) }}
          </p>
          <p
            v-if="phase === 'report' && result!.statuses[i]?.status === 'failed'"
            class="pl-6 break-all text-2xs text-error-text"
          >
            {{ result!.statuses[i]?.error?.params?.reason ?? t('structure.bill.failedUnknown') }}
          </p>
        </div>
      </div>

      <p v-if="phase === 'review'" class="text-2xs text-muted-foreground">
        {{ t('structure.bill.noRollback') }}
      </p>

      <p v-if="error" class="break-all text-xs text-error-text">
        {{ error }}
      </p>
      <!-- An errored run (a stop, a drift refusal) leaves the run's
           head applied with no report phase to say so -->
      <p v-if="error" class="text-2xs text-muted-foreground">
        {{ t('structure.bill.partialApplied') }}
      </p>

      <div v-if="phase === 'review' && worst === 'data_loss'" class="flex items-center gap-2 text-xs">
        <span class="shrink-0">{{ t('structure.bill.ritual', { table: tab.table }) }}</span>
        <input
          v-model="ritualName"
          class="h-6 min-w-0 flex-1 rounded border border-border bg-card px-2 font-mono text-data text-foreground outline-none"
        />
      </div>

      <div class="flex justify-end gap-2 pt-1">
        <template v-if="phase === 'running'">
          <UiButton variant="default" @click="emit('cancel')">
            {{ t('structure.bill.stop') }}
          </UiButton>
        </template>
        <template v-else-if="phase === 'report'">
          <UiButton variant="primary" @click="emit('close')">
            {{ t('workspace.close') }}
          </UiButton>
        </template>
        <template v-else>
          <UiButton variant="default" @click="emit('close')">
            {{ t('edit.cancel') }}
          </UiButton>
          <UiButton variant="primary" :disabled="!ritualPassed" @click="emit('apply')">
            {{ t('edit.apply') }}
          </UiButton>
        </template>
      </div>
    </div>
  </UiDialog>
</template>
