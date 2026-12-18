<script setup lang="ts">
/**
 * One labeled form row: the label in a fixed-width leading column,
 * the control fills the rest. The horizontal form's single grammar —
 * label width, type scale, and spacing live here so every form reads
 * the same. `staged` marks a row whose value diverges from its current
 * source: the label turns the success text tone (the changed-cell
 * tint's text-level sibling — a row-wide pass would bleed across rows
 * sharing one background; a bar would shift the row's layout).
 *
 * The row box is chrome-side (h-7, rem): it scales with its content
 * at every UI Scale step and is pixel-identical at 100%. Against the
 * data grid's px-locked rows the rhythm desyncs away from 100% — the
 * documented intent (design.md 节奏). True row alignment with the
 * grid stays with the surfaces that take the grid's header height
 * directly (the structure editor's attribute panel).
 * The label uses the same type step as the controls — the form reads
 * as one surface, not a caption column beside an editor column.
 * The label is Reka UI's Label primitive — a real <label for> named
 * by the formField wiring (the shells attach the ids on their own
 * roots), so a screen reader speaks the field name at the control and
 * a label click lands in it. An empty-label row (a checkbox cluster)
 * wires nothing — there is no name to point at.
 */
import { computed, useId } from 'vue'
import { Label } from 'reka-ui'
import { provideFormFieldLabel } from './formField'

const props = withDefaults(
  defineProps<{
    label: string
    /** The row's value diverges from its current source (an unsaved
     *  edit above this form's own surface). */
    staged?: boolean
    disabled?: boolean
  }>(),
  { staged: false, disabled: false },
)

// The label wiring: ids exist only for a named row — an empty-label
// row provides nothing to attach.
const labeled = computed(() => props.label !== '')
const labelId = useId()
const controlId = useId()
if (labeled.value) provideFormFieldLabel({ labelId, controlId })

</script>

<template>
  <div class="flex h-7 items-center gap-2 rounded px-1">
    <Label
      :id="labelId"
      :for="labeled ? controlId : undefined"
      class="w-24 shrink-0 truncate text-2xs"
      :class="staged ? 'text-success-text' : 'text-muted-foreground'"
    >{{ label }}</Label>
    <div class="flex min-w-0 flex-1 items-center gap-2" :class="disabled ? 'opacity-60' : ''">
      <slot />
    </div>
  </div>
</template>
