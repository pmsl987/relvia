<script setup lang="ts">
/**
 * The table options form — the options tab's tenant. Six labeled rows:
 * four closed lists (engine, charset, collation, row format — the
 * candidates synthesized client-side with the live value first, the
 * attribute form's convention) and two free texts (the counter and the
 * table comment). Every control reads the staged value and stages
 * through the one funnel; a label's staged mark follows its value's
 * drift from the live baseline.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UiFormField from '@/components/ui/UiFormField.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import type { TableOptionField } from '@/components/grid/draft/ledger'
import { charsetStageValue, collationCandidates } from '@/lib/tableOptions'

export type TableOptionStageField = TableOptionField | 'tableComment'

const props = defineProps<{
  /** The staged values (an untouched field carries its live value). */
  values: Record<TableOptionField, string> & { comment: string }
  /** The live baseline the staged marks read against. */
  originals: Record<TableOptionField, string> & { comment: string }
  disabled?: boolean
}>()

const emit = defineEmits<{
  stage: [field: TableOptionStageField, value: string]
}>()

const { t } = useI18n()

// --- closed-list candidates: the live word first, then the common
// vocabulary. SQL proper nouns stay untranslated (the attribute form's
// convention).

const engineOptions = computed(() =>
  [...new Set([props.originals.engine, 'InnoDB', 'MyISAM', 'MEMORY'])]
    .filter(Boolean)
    .map((word) => ({ value: word, label: word })),
)

const charsetOptions = computed(() =>
  [...new Set([props.originals.charset, 'utf8mb4', 'utf8mb3', 'latin1', 'ascii', 'binary'])]
    .filter(Boolean)
    .map((word) => ({ value: word, label: word })),
)

/** The collation candidates follow the charset in effect, the carried
 *  values first (binary's own single collation stops the synthesized
 *  family names). */
const collationOptions = computed(() => {
  const charset = props.values.charset || props.originals.charset
  const pool = collationCandidates(charset, [props.originals.collation, props.values.collation])
  return pool.map((word) => ({ value: word, label: word }))
})

/** Row format speaks one casing — the server's canonical uppercase —
 *  so both the baseline and the staged value normalize for the
 *  control; the catalog's own "Dynamic" folds to DYNAMIC. */
const rowFormatOptions = computed(() =>
  [...new Set([props.originals.rowFormat.toUpperCase(), 'DYNAMIC', 'COMPACT', 'REDUNDANT', 'COMPRESSED'])]
    .filter(Boolean)
    .map((word) => ({ value: word, label: word })),
)
const rowFormat = computed(() => props.values.rowFormat.toUpperCase())

// A charset pick stages the pair: the collation rides the same gesture
// when the new charset can carry it, else the charset's own default
// takes over — one undo step, and both rows show the state the server
// would land on.
function stageCharset(nextCharset: string): void {
  const collation = props.values.collation || props.originals.collation
  emit('stage', 'charset', charsetStageValue(nextCharset, collation))
}

// --- staged marks: the label tone on lines whose staged value diverged
// from the baseline (engine and row format fold case; the baseline's
// casing is the catalog's own).

const staged = computed<Record<TableOptionStageField, boolean>>(() => {
  const marks: Record<TableOptionStageField, boolean> = {
    engine: props.values.engine.trim().toLowerCase() !== props.originals.engine.trim().toLowerCase(),
    charset: props.values.charset.trim() !== props.originals.charset.trim(),
    collation: props.values.collation.trim() !== props.originals.collation.trim(),
    rowFormat: props.values.rowFormat.trim().toUpperCase() !== props.originals.rowFormat.trim().toUpperCase(),
    autoIncrement: props.values.autoIncrement.trim() !== props.originals.autoIncrement.trim(),
    tableComment: props.values.comment !== props.originals.comment,
  }
  return marks
})
</script>

<template>
  <div class="flex max-w-lg flex-col gap-1 px-2 py-1.5">
    <UiFormField
      :label="t('structure.options.engine')"
      :staged="staged.engine"
      :disabled="disabled"
    >
      <UiSelect
        :model-value="values.engine"
        :options="engineOptions"
        :disabled="disabled"
        class="w-full"
        @update:model-value="emit('stage', 'engine', $event)"
      />
    </UiFormField>
    <UiFormField
      :label="t('structure.options.autoIncrement')"
      :staged="staged.autoIncrement"
      :disabled="disabled"
    >
      <UiInput
        :model-value="values.autoIncrement"
        mono
        :disabled="disabled"
        @update:model-value="emit('stage', 'autoIncrement', $event)"
      />
    </UiFormField>
    <UiFormField
      :label="t('structure.options.charset')"
      :staged="staged.charset"
      :disabled="disabled"
    >
      <UiSelect
        :model-value="values.charset"
        :options="charsetOptions"
        :disabled="disabled"
        class="w-full"
        @update:model-value="stageCharset"
      />
    </UiFormField>
    <UiFormField
      :label="t('structure.options.collation')"
      :staged="staged.collation"
      :disabled="disabled"
    >
      <UiSelect
        :model-value="values.collation"
        :options="collationOptions"
        :disabled="disabled"
        class="w-full"
        @update:model-value="emit('stage', 'collation', $event)"
      />
    </UiFormField>
    <UiFormField
      :label="t('structure.options.rowFormat')"
      :staged="staged.rowFormat"
      :disabled="disabled"
    >
      <UiSelect
        :model-value="rowFormat"
        :options="rowFormatOptions"
        :disabled="disabled"
        class="w-full"
        @update:model-value="emit('stage', 'rowFormat', $event)"
      />
    </UiFormField>
    <UiFormField
      :label="t('structure.shared.tableComment')"
      :staged="staged.tableComment"
      :disabled="disabled"
    >
      <UiInput
        :model-value="values.comment"
        :disabled="disabled"
        @update:model-value="emit('stage', 'tableComment', $event)"
      />
    </UiFormField>
  </div>
</template>
