<script setup lang="ts">
/**
 * Database-type mark per driver (asset source: devicon, MIT), rendered
 * inline so the fill follows currentColor. One status mechanism for
 * all tones: brand color = reachable, muted = never probed, error
 * red = failed. The caller swaps the icon for a spinner while
 * loading. Unknown drivers fall back to the generic database mark.
 */
import { computed } from 'vue'
import { Database } from 'lucide-vue-next'
import mysqlSvg from 'devicon/icons/mysql/mysql-original.svg?raw'

const props = defineProps<{ driver: string; state?: 'brand' | 'muted' | 'error' }>()

/** Mark assets keyed by driver name. */
const DRIVER_SVGS: Record<string, string> = {
  mysql: mysqlSvg,
}

const svg = computed(() => DRIVER_SVGS[props.driver] ?? '')

/** Brand tone read from the asset itself — the svg file stays the
 *  single source of the brand color. */
const BRAND_FILL = /fill="(#[0-9A-Fa-f]{6})"/.exec(mysqlSvg)?.[1] ?? ''
</script>

<template>
  <span
    v-if="svg"
    class="driver-mark shrink-0"
    :class="state === 'error' ? 'text-error-text' : state === 'muted' ? 'text-muted-foreground/60' : ''"
    :style="state === 'brand' || state === undefined ? { color: BRAND_FILL } : undefined"
    role="img"
    :aria-label="props.driver"
    v-html="svg"
  />
  <Database v-else class="shrink-0 text-muted-foreground" />
</template>

<style scoped>
.driver-mark :deep(svg) {
  display: block;
  width: 100%;
  height: 100%;
}
.driver-mark :deep(path) {
  fill: currentColor;
}
</style>
