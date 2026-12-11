<script setup lang="ts">
/**
 * Custom dropdown (not a native <select>): native select popups are an
 * OS-level window that webview shells (Wails) render unreliably, and a
 * custom layer also keeps full token styling. Keyboard: arrows, enter,
 * escape; closes on outside click — the outside press is taken in
 * capture phase, since a bubble-phase channel is blind to every
 * `mousedown.stop` on the way (see UiPopoverMenu). The trigger sits
 * inside the root, so its press is the toggle's business, never a
 * dismissal.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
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
    /** field: the boxed form control; ghost: the borderless toolbar
     *  form that only surfaces on hover. */
    variant?: 'field' | 'ghost'
    /** Fix the button width to the widest option: switching options
     *  never resizes the control. */
    fitContent?: boolean
    /** md: modal forms (text-sm); sm: toolbars and dense panels
     *  (text-xs); 2xs: embedded micro surfaces — the popover's own
     *  tier, mono type at the content size with an h-6 trigger and a
     *  text-3xs list (the auxiliary tier). */
    size?: '2xs' | 'sm' | 'md'
    /** A disabled select never opens: the trigger dims, the pointer
     *  and the keyboard both refuse it. */
    disabled?: boolean
  }>(),
  { placeholder: '', compact: false, variant: 'field', fitContent: false, size: 'sm', disabled: false },
)
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const open = ref(false)
const activeIndex = ref(-1)
const root = ref<HTMLElement | null>(null)
const measureHost = ref<HTMLElement | null>(null)
const contentWidth = ref(0)

const selected = computed(() => props.options.find((option) => option.value === props.modelValue))

// Width of the widest label, measured in a hidden off-flow layer —
// canvas text metrics would not account for the applied font stack.
async function measure(): Promise<void> {
  await nextTick()
  let widest = 0
  for (const child of measureHost.value?.children ?? []) {
    widest = Math.max(widest, (child as HTMLElement).offsetWidth)
  }
  contentWidth.value = widest
}

watch(() => props.options, () => void measure(), { immediate: true })
onMounted(() => void measure())

/** Padding + gap + chevron around the label, per variant. */
const chromeWidth = computed(() =>
  props.variant === 'ghost' ? 28 : 34,
)

const buttonStyle = computed(() =>
  props.fitContent && contentWidth.value > 0
    ? { width: contentWidth.value + chromeWidth.value + 'px' }
    : undefined,
)

function toggle(): void {
  if (props.disabled) return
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

onMounted(() => document.addEventListener('mousedown', onDocumentClick, true))
onBeforeUnmount(() => document.removeEventListener('mousedown', onDocumentClick, true))
</script>

<template>
  <div ref="root" class="relative" @keydown="onKeydown">
    <!-- hidden label-measuring layer, off the layout -->
    <span
      ref="measureHost"
      class="pointer-events-none invisible absolute top-0 left-0 whitespace-nowrap text-xs"
      aria-hidden="true"
    >
      <span v-for="option in options" :key="option.value">{{ option.label }}</span>
    </span>
    <button
      type="button"
      class="group flex w-full cursor-pointer items-center gap-1 rounded outline-none disabled:cursor-not-allowed disabled:opacity-60"
      :style="buttonStyle"
      :disabled="disabled"
      :class="[
        variant === 'ghost'
          ? size === '2xs'
            ? 'h-6 justify-start px-1.5 font-mono text-2xs hover:bg-foreground/5'
            : 'justify-start px-1.5 py-1 text-xs hover:bg-foreground/5'
          : 'justify-between border border-input bg-card focus:border-ring' +
              (compact
                ? ' py-0.5 px-2 text-xs'
                : size === 'md'
                  ? ' px-3 py-1.5 text-sm'
                  : size === '2xs'
                    ? ' h-6 px-2 font-mono text-2xs'
                    : ' px-2 py-1 text-xs'),
      ]"
      @click="toggle"
    >
      <span
        class="truncate"
        :class="[
          variant === 'ghost' && selected && size !== '2xs' ? 'font-medium' : '',
          selected ? '' : 'text-muted-foreground',
        ]"
      >
        {{ selected?.label ?? placeholder }}
      </span>
      <!-- ghost follows breadcrumb grammar: the chevron surfaces with the
           hover background — chrome hides until the control is addressed -->
      <ChevronDown
        class="size-3 shrink-0 text-muted-foreground transition"
        :class="[
          open ? 'rotate-180' : '',
          variant === 'ghost' && !open ? 'opacity-0 group-hover:opacity-100' : '',
        ]"
      />
    </button>

    <div
      v-if="open"
      :class="[
        'absolute z-40 mt-1 max-h-60 w-full overflow-auto rounded-md border border-border bg-popover/90 p-1 shadow-2 backdrop-blur-md',
        size === '2xs' ? 'font-mono text-3xs' : 'text-2xs',
      ]"
    >
      <button
        v-for="(option, index) in options"
        :key="option.value"
        type="button"
        class="flex w-full cursor-pointer items-center rounded px-1.5 py-1 text-left hover:bg-foreground/5"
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
