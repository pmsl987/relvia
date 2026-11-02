<script setup lang="ts">
/**
 * Custom dropdown (not a native <select>): native select popups are an
 * OS-level window that webview shells (Wails) render unreliably, and a
 * custom layer also keeps full token styling. Keyboard: arrows, enter,
 * escape; closes on outside click.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ChevronDown } from 'lucide-vue-next'

export interface SelectOption {
  value: string
  label: string
}

const props = withDefaults(
  defineProps<{
    modelValue: string
    options: SelectOption[]
    placeholder?: string
    compact?: boolean
  }>(),
  { placeholder: '', compact: false },
)
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const open = ref(false)
const activeIndex = ref(-1)
const root = ref<HTMLElement | null>(null)

const selected = computed(() => props.options.find((option) => option.value === props.modelValue))

function toggle(): void {
  if (open.value) {
    close()
    return
  }
  activeIndex.value = props.options.findIndex((option) => option.value === props.modelValue)
  open.value = true
}

function close(): void {
  open.value = false
}

function choose(option: SelectOption): void {
  emit('update:modelValue', option.value)
  close()
}

function onKeydown(event: KeyboardEvent): void {
  if (!open.value) {
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
      event.preventDefault()
      toggle()
    }
    return
  }
  switch (event.key) {
    case 'Escape':
      close()
      break
    case 'ArrowDown':
      event.preventDefault()
      activeIndex.value = Math.min(activeIndex.value + 1, props.options.length - 1)
      break
    case 'ArrowUp':
      event.preventDefault()
      activeIndex.value = Math.max(activeIndex.value - 1, 0)
      break
    case 'Enter':
      event.preventDefault()
      if (activeIndex.value >= 0) choose(props.options[activeIndex.value])
      break
  }
}

function onDocumentClick(event: MouseEvent): void {
  if (root.value && !root.value.contains(event.target as Node)) close()
}

onMounted(() => document.addEventListener('mousedown', onDocumentClick))
onBeforeUnmount(() => document.removeEventListener('mousedown', onDocumentClick))
</script>

<template>
  <div ref="root" class="relative" @keydown="onKeydown">
    <button
      type="button"
      class="flex w-full cursor-pointer items-center justify-between gap-1 rounded-md border border-input bg-background px-2 outline-none focus:border-ring"
      :class="compact ? 'py-1 text-xs' : 'py-1.5 text-sm'"
      @click="toggle"
    >
      <span :class="selected ? '' : 'text-muted-foreground'">
        {{ selected?.label ?? placeholder }}
      </span>
      <ChevronDown
        class="size-3 shrink-0 text-muted-foreground transition-transform"
        :class="open ? 'rotate-180' : ''"
      />
    </button>

    <div
      v-if="open"
      class="absolute z-40 mt-1 max-h-60 w-full overflow-auto rounded-md border border-border bg-popover py-1 text-xs shadow-2"
    >
      <button
        v-for="(option, index) in options"
        :key="option.value"
        type="button"
        class="mx-1 flex w-[calc(100%-0.5rem)] cursor-pointer items-center rounded-md px-1.5 py-1 text-left hover:bg-accent"
        :class="[
          index === activeIndex ? 'bg-accent' : '',
          option.value === modelValue ? 'font-medium text-primary' : '',
        ]"
        @click="choose(option)"
        @mouseenter="activeIndex = index"
      >
        {{ option.label }}
      </button>
    </div>
  </div>
</template>
