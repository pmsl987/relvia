<script setup lang="ts">
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiDriverIcon from '@/components/ui/UiDriverIcon.vue'
import mongodbOriginal from 'devicon/icons/mongodb/mongodb-original.svg?url'
import redisOriginal from 'devicon/icons/redis/redis-original.svg?url'
import sqliteOriginal from 'devicon/icons/sqlite/sqlite-original.svg?url'

/** Preview rows: solid-style devicon marks a future release might
 *  adopt. Mapped drivers (mysql) render through the component. */
const preview = [
  { name: 'sqlite', src: sqliteOriginal },
  { name: 'redis', src: redisOriginal },
  { name: 'mongodb', src: mongodbOriginal },
]

const tones = ['brand', 'muted', 'error'] as const
const sizes = ['size-3.5', 'size-4', 'size-5'] as const
</script>

<template>
  <DocShell
    name="Driver Icon"
    purpose="The database-type mark (devicon assets, MIT), rendered inline so the fill follows currentColor. The tone doubles as the connection status: brand = reachable, muted = never probed, error = failed."
  >
    <DocSection title="Brand marks">
      <div class="flex max-w-xl flex-wrap items-center gap-4">
        <div class="flex w-20 flex-col items-center gap-1">
          <UiDriverIcon driver="mysql" class="size-5" />
          <span class="text-3xs text-muted-foreground">mysql</span>
        </div>
        <div
          v-for="mark in preview"
          :key="mark.name"
          class="flex w-20 flex-col items-center gap-1"
        >
          <img :src="mark.src" :alt="mark.name" class="size-5" />
          <span class="text-3xs text-muted-foreground">{{ mark.name }}</span>
        </div>
      </div>
      <template #notes>
        MySQL renders through the live component (mapped); the rest are
        raw devicon assets listed for future adoption. Only solid-style
        marks belong here — devicon ships mariadb/postgresql as outline
        art with no solid variant, so adopting those means sourcing
        matching marks first. Only mapped drivers show in the product.
      </template>
    </DocSection>

    <DocSection title="Status tones × sizes">
      <div class="flex max-w-xl flex-col gap-2">
        <div v-for="tone in tones" :key="tone" class="flex items-center gap-4">
          <span class="w-12 text-3xs text-muted-foreground">{{ tone }}</span>
          <UiDriverIcon
            v-for="size in sizes"
            :key="size"
            driver="mysql"
            :state="tone"
            :class="size"
          />
        </div>
      </div>
      <template #notes>
        The tree row renders size-4; the manager list uses size-4 inside
        a size-7 muted tile. While schemas load the caller swaps the
        icon for a spinner.
      </template>
    </DocSection>
  </DocShell>
</template>
