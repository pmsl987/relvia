<script setup lang="ts">
/**
 * Text-field context menu (pattern layer): cut / copy / paste / select
 * all on a UiPopoverMenu, replacing the WebView default. The host owns
 * the input element and the open state; actions go through the standard
 * APIs (setRangeText + a synthetic input event keeps v-model in sync).
 */
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { DropdownMenuItem } from 'reka-ui'
import { Copy, Scissors, ClipboardPaste, TextSelect } from 'lucide-vue-next'
import UiPopoverMenu from './UiPopoverMenu.vue'
import UiPopoverItem from './UiPopoverItem.vue'

const props = defineProps<{
  input: HTMLInputElement | HTMLTextAreaElement | null
  open: boolean
  x: number
  y: number
  /** A readonly field: cut and paste stay dimmed — setRangeText would
   *  mutate the display with no buffer behind it to stage into. */
  readOnly?: boolean
}>()

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()

// Selection state is read once per open — it is not reactive, and the
// menu is the only thing that should change between open and action.
const hasSelection = ref(false)
const hasText = ref(false)

watch(
  () => props.open,
  (open) => {
    const el = props.input
    if (!open || !el) return
    hasSelection.value = (el.selectionStart ?? 0) !== (el.selectionEnd ?? 0)
    hasText.value = el.value.length > 0
  },
)

function close(): void {
  emit('close')
  // Desktop convention: focus returns to the field the menu acted on.
  props.input?.focus()
}

/** Insert text at the selection and notify v-model (setRangeText is silent). */
function replaceSelection(text: string): void {
  const el = props.input
  if (!el) return
  el.setRangeText(text, el.selectionStart ?? 0, el.selectionEnd ?? 0, 'end')
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function selectedText(): string {
  const el = props.input
  if (!el) return ''
  return el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0)
}

async function cut(): Promise<void> {
  await navigator.clipboard.writeText(selectedText())
  replaceSelection('')
  close()
}

async function copy(): Promise<void> {
  await navigator.clipboard.writeText(selectedText())
  close()
}

async function paste(): Promise<void> {
  // Empty clipboard (or a denied read) is a no-op, not an error.
  const text = await navigator.clipboard.readText()
  if (text) replaceSelection(text)
  close()
}

function selectAll(): void {
  props.input?.select()
  close()
}
</script>

<template>
  <UiPopoverMenu :open="open" :x="x" :y="y" @close="close">
    <DropdownMenuItem as-child :disabled="readOnly || !hasSelection" @select="cut">
      <UiPopoverItem>
        <Scissors class="size-2.5 shrink-0" />
        {{ t('editMenu.cut') }}
        <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">Ctrl+X</span>
      </UiPopoverItem>
    </DropdownMenuItem>
    <DropdownMenuItem as-child :disabled="!hasSelection" @select="copy">
      <UiPopoverItem>
        <Copy class="size-2.5 shrink-0" />
        {{ t('editMenu.copy') }}
        <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">Ctrl+C</span>
      </UiPopoverItem>
    </DropdownMenuItem>
    <DropdownMenuItem as-child :disabled="readOnly" @select="paste">
      <UiPopoverItem>
        <ClipboardPaste class="size-2.5 shrink-0" />
        {{ t('editMenu.paste') }}
        <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">Ctrl+V</span>
      </UiPopoverItem>
    </DropdownMenuItem>
    <div class="mx-1.5 my-0.5 border-t border-border" />
    <DropdownMenuItem as-child :disabled="!hasText" @select="selectAll">
      <UiPopoverItem>
        <TextSelect class="size-2.5 shrink-0" />
        {{ t('editMenu.selectAll') }}
        <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">Ctrl+A</span>
      </UiPopoverItem>
    </DropdownMenuItem>
  </UiPopoverMenu>
</template>
