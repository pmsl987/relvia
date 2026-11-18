<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    modelValue: number
    min: number
    max: number
    step?: number
    disabled?: boolean
  }>(),
  { step: 1, disabled: false },
)
const emit = defineEmits<{ 'update:modelValue': [value: number] }>()

// The filled share of the track, as a CSS percentage — the gradient
// hard stop lands there, so the fill follows the thumb exactly.
const fill = computed(() =>
  props.max === props.min ? '0%' : `${((props.modelValue - props.min) / (props.max - props.min)) * 100}%`,
)
</script>

<template>
  <input
    type="range"
    :min="min"
    :max="max"
    :step="step"
    :value="modelValue"
    :disabled="disabled"
    class="ui-slider h-4 w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
    :style="{ '--fill': fill }"
    @input="emit('update:modelValue', Number(($event.target as HTMLInputElement).value))"
  />
</template>

<!-- Unscoped on purpose: the ::-webkit-slider pseudo-elements do not
     match under Vue's scoped attribute suffix; the .ui-slider class is
     the namespace. -->
<style>
input.ui-slider {
  -webkit-appearance: none;
  appearance: none;
  background: transparent;
}

input.ui-slider::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 9999px;
  background: linear-gradient(
    to right,
    var(--color-primary) var(--fill),
    var(--color-muted) var(--fill)
  );
}

input.ui-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 12px;
  height: 12px;
  margin-top: -4px;
  border-radius: 9999px;
  background: var(--color-primary);
  border: none;
  box-shadow: var(--shadow-1);
  transition: transform 100ms var(--ease-back-out);
}

input.ui-slider:active::-webkit-slider-thumb {
  transform: scale(1.25);
}

input.ui-slider:focus-visible::-webkit-slider-thumb {
  outline: 2px solid var(--color-ring);
  outline-offset: 1px;
}
</style>