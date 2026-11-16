<script setup lang="ts">
withDefaults(
  defineProps<{
    modelValue: boolean
    disabled?: boolean
  }>(),
  { disabled: false },
)
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()
</script>

<template>
  <label class="flex cursor-pointer items-center gap-1.5 text-xs text-foreground" :class="disabled ? 'opacity-50' : ''">
    <input
      type="checkbox"
      :checked="modelValue"
      :disabled="disabled"
      class="size-3 accent-primary"
      @change="emit('update:modelValue', ($event.target as HTMLInputElement).checked)"
    />
    <slot />
  </label>
</template>
