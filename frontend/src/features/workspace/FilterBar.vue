<script setup lang="ts">
/**
 * The smart filter bar: conditions as chips, built into a filter AST for
 * query.exec. v1 operators per prototype: eq / ne / like / in.
 */
import { computed, nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Plus, X } from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiPopover from '@/components/ui/UiPopover.vue'
import type { ColumnMeta } from '@/features/schema-tree/schemaTree'

/** One committed filter condition. */
interface Condition {
  id: number
  column: string
  op: 'eq' | 'ne' | 'like' | 'in'
  value: string
}

const props = defineProps<{ columns: ColumnMeta[] }>()
const emit = defineEmits<{ execute: [filter: unknown | undefined] }>()

const { t } = useI18n()

const OPERATORS = [
  { value: 'eq', label: 'filter.opEq' },
  { value: 'ne', label: 'filter.opNe' },
  { value: 'like', label: 'filter.opLike' },
  { value: 'in', label: 'filter.opIn' },
] as const

const conditions = ref<Condition[]>([])
const columnPickerOpen = ref(false)
const columnSearch = ref('')

/** The condition being edited inline: one state, one shape. */
interface DraftCondition {
  column: string
  op: Condition['op']
  value: string
}

const draft = ref<DraftCondition | null>(null)
const opPickerOpen = ref(false)
const draftValueInput = ref<HTMLInputElement | null>(null)

function focusDraftInput(): void {
  void nextTick(() => draftValueInput.value?.focus())
}

let nextConditionId = 1

const visibleColumns = computed(() => {
  const keyword = columnSearch.value.trim().toLowerCase()
  if (!keyword) return props.columns
  return props.columns.filter((column) => column.name.toLowerCase().includes(keyword))
})

const operatorLabel = (op: Condition['op']): string => {
  const entry = OPERATORS.find((candidate) => candidate.value === op)
  return entry ? t(entry.label) : op
}

function beginDraft(column: string): void {
  columnPickerOpen.value = false
  columnSearch.value = ''
  draft.value = { column, op: 'eq', value: '' }
  focusDraftInput()
}

function setOperator(op: Condition['op']): void {
  if (draft.value) draft.value.op = op
  opPickerOpen.value = false
  focusDraftInput()
}

/** Commit the draft as a chip. */
function commitDraft(): void {
  if (!draft.value || draft.value.value.trim() === '') return
  conditions.value.push({ ...draft.value, id: nextConditionId++, value: draft.value.value.trim() })
  draft.value = null
  execute()
}

function cancelDraft(): void {
  draft.value = null
}

function removeCondition(id: number): void {
  conditions.value = conditions.value.filter((condition) => condition.id !== id)
  execute()
}

function editCondition(condition: Condition): void {
  removeCondition(condition.id)
  draft.value = { column: condition.column, op: condition.op, value: condition.value }
  focusDraftInput()
}

function reset(): void {
  conditions.value = []
  draft.value = null
  execute()
}

/** Build the wire AST (v1: all parts AND-combined) and execute. */
function execute(): void {
  if (conditions.value.length === 0) {
    emit('execute', undefined)
    return
  }
  emit('execute', {
    kind: 'logical',
    op: 'and',
    parts: conditions.value.map((condition) => ({
      kind: 'compare',
      column: condition.column,
      op: condition.op,
      value: condition.op === 'in' ? condition.value.split(',').map((part) => part.trim()) : condition.value,
    })),
  })
}

function chipText(condition: Condition): string {
  const value = condition.op === 'in' ? `(${condition.value})` : `'${condition.value}'`
  const operator = condition.op === 'eq' ? '=' : condition.op === 'ne' ? '≠' : condition.op === 'like' ? '~' : '∈'
  return `${condition.column} ${operator} ${value}`
}
</script>

<template>
  <div class="flex min-h-8 items-center gap-1 px-2 py-1">
    <!-- committed chips -->
    <button
      v-for="condition in conditions"
      :key="condition.id"
      class="group inline-flex h-5 cursor-pointer items-center gap-1 rounded-sm border border-primary/30 bg-primary/10 px-1.5 font-mono text-xs text-primary"
      :title="t('filter.editChip')"
      @click="editCondition(condition)"
    >
      <span>{{ chipText(condition) }}</span>
      <span class="rounded p-0.5 opacity-0 hover:bg-primary/20 group-hover:opacity-100" @click.stop="removeCondition(condition.id)">
        <X class="size-2.5" />
      </span>
    </button>

    <!-- draft: column [op] [value] -->
    <div v-if="draft" class="flex h-5 items-center gap-1 rounded-sm border border-primary/50 bg-primary/5 px-1 font-mono text-xs">
      <span class="text-primary">{{ draft.column }}</span>
      <UiPopover v-model:open="opPickerOpen" width="7rem">
        <template #trigger>
          <button class="cursor-pointer rounded bg-primary/10 px-1 text-primary underline decoration-dotted">
            {{ operatorLabel(draft.op) }}
          </button>
        </template>
        <button
          v-for="op in OPERATORS"
          :key="op.value"
          class="flex w-full cursor-pointer items-center px-2 py-1 text-left hover:bg-accent"
          @click="setOperator(op.value)"
        >
          {{ t(op.label) }}
        </button>
      </UiPopover>
      <input
        ref="draftValueInput"
        v-model="draft.value"
        class="w-28 bg-transparent font-mono text-xs outline-none placeholder:text-muted-foreground/50"
        :placeholder="t('filter.valuePlaceholder')"
        @keydown.enter.prevent="commitDraft"
        @keydown.esc.prevent="cancelDraft"
        @blur="commitDraft"
      />
    </div>

    <!-- add condition -->
    <UiPopover v-if="!draft" v-model:open="columnPickerOpen" width="14rem">
      <template #trigger>
        <UiButton variant="ghost" size="sm" class="text-muted-foreground">
          <Plus class="size-3" />
          {{ t('filter.addCondition') }}
        </UiButton>
      </template>
      <div class="p-1">
        <UiInput v-model="columnSearch" :placeholder="t('filter.searchColumn')" compact />
      </div>
      <div class="max-h-56 overflow-auto">
        <button
          v-for="column in visibleColumns"
          :key="column.name"
          class="flex w-full cursor-pointer items-center gap-1 px-2 py-1 text-left font-mono hover:bg-accent"
          @click="beginDraft(column.name)"
        >
          <span :class="column.is_primary ? 'font-semibold' : ''">{{ column.name }}</span>
          <span class="ml-auto text-[10px] text-muted-foreground">{{ column.type }}</span>
        </button>
      </div>
    </UiPopover>

    <div class="ml-auto flex items-center gap-1" v-if="conditions.length > 0">
      <UiButton variant="ghost" size="sm" class="text-muted-foreground" @click="reset">
        {{ t('filter.reset') }}
      </UiButton>
    </div>
  </div>
</template>
