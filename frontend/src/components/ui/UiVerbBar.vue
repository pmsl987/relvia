<script setup lang="ts">
/**
 * The edit verb bar, the commit grammar: the row verbs' slot, the
 * divider, the commit group (apply, the stop/discard slot swap, undo)
 * and the counts slot — one rhythm every editing surface shares. The
 * verbs and gates read the session contract; scenario differences
 * enter through the slots, never through modes.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, CircleStop, RotateCcw, Undo2 } from 'lucide-vue-next'
import UiButton from './UiButton.vue'
import type { EditSessionContract } from './verbBar'

const props = defineProps<{
  /** The session's contract; absent renders the shell (slots) only. */
  contract?: EditSessionContract
  /** The undo verb mounts only where the active surface owns a stack. */
  undoable?: boolean
}>()

const { t } = useI18n()

const pending = computed(() => props.contract?.pending.value ?? 0)
const applying = computed(() => props.contract?.applying.value ?? false)
const canApply = computed(() => props.contract?.canApply.value ?? false)
const canDiscard = computed(() => props.contract?.canDiscard.value ?? false)
const canUndo = computed(() => props.contract?.canUndo.value ?? false)
</script>

<template>
  <div class="flex shrink-0 items-center gap-2 border-t border-border px-2 py-0.5">
    <slot name="row-verbs" />
    <div v-if="$slots['row-verbs'] && contract" class="h-4 w-px shrink-0 bg-border" />
    <div v-if="contract" class="flex items-center gap-0.5">
      <UiButton
        class="h-6"
        :variant="pending > 0 ? 'primary' : 'ghost'"
        size="sm"
        :loading="applying"
        :disabled="!canApply"
        @click="contract?.apply()"
      >
        <Check v-if="!applying" class="size-3" />
        {{ t('edit.apply') }}
      </UiButton>
      <UiButton
        v-if="applying"
        variant="ghost"
        size="sm"
        class="h-6 text-error-text"
        @click="contract?.stop()"
      >
        <CircleStop class="size-3" />
        {{ t('workspace.stop') }}
      </UiButton>
      <UiButton
        v-else
        variant="ghost"
        size="sm"
        class="h-6"
        :class="pending > 0 ? 'text-error-text' : ''"
        :disabled="!canDiscard"
        @click="contract?.discard()"
      >
        <RotateCcw class="size-3" />
        {{ t('edit.discard') }}
      </UiButton>
      <UiButton
        v-if="undoable"
        variant="ghost"
        size="sm"
        class="h-6"
        title="Ctrl+Z"
        :disabled="!canUndo"
        @click="contract?.undo()"
      >
        <Undo2 class="size-3" />
        {{ t('edit.undo') }}
      </UiButton>
    </div>
    <slot name="counts" />
    <slot name="append" />
  </div>
</template>
