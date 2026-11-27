<script setup lang="ts" generic="Id extends number | string">
/**
 * The draft grid's cell menu renderer: the declared items in order,
 * visibility filtered against the open scope. A verb runs against the
 * scope snapshot after the menu closes.
 */
import { computed } from 'vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import type { MenuItem, MenuScope } from './menu'

const props = defineProps<{ items: MenuItem<Id>[]; scope: MenuScope<Id> | null }>()

const emit = defineEmits<{ close: [] }>()

const visibleItems = computed(() => {
  const open = props.scope
  if (!open) return []
  return props.items.filter((item) => (item.visible ? item.visible(open) : true))
})

function run(item: MenuItem<Id>): void {
  const open = props.scope
  if (!open) return
  emit('close')
  item.run(open)
}
</script>

<template>
  <UiPopoverMenu :open="!!scope" :x="scope?.x ?? 0" :y="scope?.y ?? 0" @close="emit('close')">
    <template v-if="scope">
      <UiPopoverItem
        v-for="item in visibleItems"
        :key="item.verb"
        :disabled="item.disabled ? !item.disabled(scope) : false"
        @click="run(item)"
      >
        <component :is="item.icon" class="size-2.5 shrink-0" />
        {{ item.label(scope) }}
      </UiPopoverItem>
    </template>
  </UiPopoverMenu>
</template>
