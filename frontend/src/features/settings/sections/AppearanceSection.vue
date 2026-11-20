<script setup lang="ts">
/**
 * Appearance settings in two groups: style (the modern/retro style
 * cards as an axis over any theme; one theme menu for light/dark/
 * system and the named packs — the tone/shadow dials are parked,
 * their calibration baked into the stylesheet) and typography (scale,
 * fonts, data size); language sits between the groups. Writes through
 * the appearance composables; reads no props — the settings shell
 * owns layout, this owns the form.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UiButton from '@/components/ui/UiButton.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import UiSlider from '@/components/ui/UiSlider.vue'
import { setLocale } from '@/lib/i18n'
import {
  fontAvailable,
  useTheme,
  useThemePack,
  useUiScale,
  useFontPrefs,
  useSurfacePreset,
  type SurfacePreset,
  type UiScale,
} from '@/lib/theme'

const { t, locale } = useI18n()
const { mode, setMode } = useTheme()
const { scale, scaleRange, setScale } = useUiScale()
const { fontPrefs, fontSteps, setFontPrefs } = useFontPrefs()
const { surface, setSurface } = useSurfacePreset()
const { pack, setPack } = useThemePack()

// Parked (2026-11-20): the tone/shadow dials came out of the form —
// their calibration is baked into the stylesheet (style.css) and
// HIERARCHY_DEFAULT in theme.ts. To revive, restore the
// useHierarchyPrefs + resolved imports, this block, and the two rows
// in the template below.
// const { hierarchy, setHierarchy } = useHierarchyPrefs()
// // The hierarchy dials edit the theme the user is looking at; each
// // theme keeps its own values.
// const activeTheme = computed(() => resolved(mode.value))
// const tonePick = computed({
//   get: () => hierarchy.value[activeTheme.value].tone,
//   set: (value: number) => setHierarchy({ [activeTheme.value]: { tone: value } }),
// })
// const shadowPick = computed({
//   get: () => hierarchy.value[activeTheme.value].shadow,
//   set: (value: number) => setHierarchy({ [activeTheme.value]: { shadow: value } }),
// })

// Scale is a pick, not a drag: a menu commits once per choice, so the
// form never zooms under the pointer mid-adjust.
const scaleOptions = scaleRange.values.map((value: number) => ({
  value: String(value),
  label: `${value}%`,
}))
const scalePick = computed({
  get: () => String(scale.value),
  set: (value: string) => setScale(value as UiScale),
})
const fontPick = computed({
  get: () => fontPrefs.value.dataFontSize,
  set: (value: number) => setFontPrefs({ dataFontSize: value }),
})

// Offered faces are filtered by what the machine really has; a picked
// face that later disappears degrades to the fallback in the stack.
// The first entry is the default (value '' — no override), named by
// the face the stack actually resolves to on this machine.
const monoDefault = ['SF Mono', 'Fira Code', 'JetBrains Mono', 'Consolas'].find(fontAvailable) ?? ''
const sansDefault = fontAvailable('Segoe UI') ? 'Segoe UI' : ''
const monoFaces = ['Consolas', 'Cascadia Mono', 'JetBrains Mono', 'Courier New'].filter(fontAvailable)
const sansFaces = ['Segoe UI', 'Microsoft YaHei', 'Noto Sans SC'].filter(fontAvailable)

const monoOption = computed(() => [
  { value: '', label: `${monoDefault}${t('settings.fontDefaultSuffix')}` },
  ...monoFaces.filter((face) => face !== monoDefault).map((face) => ({ value: face, label: face })),
])
const sansOption = computed(() => [
  { value: '', label: `${sansDefault}${t('settings.fontDefaultSuffix')}` },
  ...sansFaces.filter((face) => face !== sansDefault).map((face) => ({ value: face, label: face })),
])
const monoPick = computed({
  get: () => fontPrefs.value.mono,
  set: (value: string) => setFontPrefs({ mono: value }),
})
const sansPick = computed({
  get: () => fontPrefs.value.sans,
  set: (value: string) => setFontPrefs({ sans: value }),
})

/** One theme menu — the IDEA model: the light/dark/system picks and
 *  the named packs are one flat list of looks. A pack entry owns the
 *  whole palette while it is on; a default entry hands the chrome
 *  back. The surface style (modern/retro cards above) is a separate
 *  axis that rides any theme. */
const PACK_CHOICES = ['monokai', 'oneDark', 'dracula', 'solarizedLight', 'solarizedDark'] as const

function isPackChoice(choice: ThemeChoice): choice is (typeof PACK_CHOICES)[number] {
  return (PACK_CHOICES as readonly string[]).includes(choice)
}

type ThemeChoice = 'system' | 'light' | 'dark' | (typeof PACK_CHOICES)[number]

// Locale-reactive: the labels rebuild when the language flips (a
// plain array would keep the first language's words).
const themeOptions = computed<{ value: ThemeChoice; label: string }[]>(() => [
  { value: 'system', label: t('settings.themeSystem') },
  { value: 'light', label: t('settings.themeLight') },
  { value: 'dark', label: t('settings.themeDark') },
  { value: 'monokai', label: 'Monokai' },
  { value: 'oneDark', label: 'One Dark' },
  { value: 'dracula', label: 'Dracula' },
  { value: 'solarizedLight', label: t('settings.packSolarizedLight') },
  { value: 'solarizedDark', label: t('settings.packSolarizedDark') },
])
const themePick = computed<ThemeChoice>({
  get: () => (pack.value !== 'default' ? pack.value : mode.value),
  set: (choice) => {
    if (isPackChoice(choice)) setPack(choice)
    else {
      setPack('default')
      setMode(choice)
    }
  },
})

/** Preset cards are this section's only previewed group — the
 * difference between presets is surface separation, which only a
 * miniature reads at a glance. Fixed zinc palette classes, so the
 * preview never follows the live theme. The style itself applies to
 * every theme: over a pack, the same separation is re-derived from
 * the pack's own colors. */
interface PresetCard {
  value: SurfacePreset
  label: string
  surface: string
  card: string
  cardBg: string
  band: string
}

const presetCards = computed<PresetCard[]>(() => [
  {
    value: 'modern',
    label: t('settings.presetModern'),
    surface: 'bg-zinc-100',
    card: '',
    cardBg: 'bg-zinc-50',
    band: 'bg-zinc-200',
  },
  {
    value: 'retro',
    label: t('settings.presetRetro'),
    surface: 'bg-zinc-200',
    card: 'border border-zinc-500 shadow-1',
    cardBg: 'bg-white',
    band: 'bg-zinc-500',
  },
])
</script>

<template>
  <div class="max-w-md space-y-5">
    <p class="text-xs font-medium text-foreground">{{ t('settings.styleSection') }}</p>
    <div>
      <p class="mb-1.5 text-xs text-muted-foreground">{{ t('settings.preset') }}</p>
      <div class="flex gap-2">
        <button
          v-for="preset in presetCards"
          :key="preset.value"
          class="flex w-24 cursor-pointer flex-col gap-1 rounded-md border p-1"
          :class="
            surface === preset.value
              ? 'border-primary'
              : 'border-border hover:border-muted-foreground/40'
          "
          :title="preset.label"
          @click="setSurface(preset.value)"
        >
          <span class="block h-14 overflow-hidden rounded" :class="preset.surface">
            <span :class="preset.band" class="block h-2" />
            <span class="flex gap-1 p-1">
              <span class="block h-8 w-3 rounded" :class="[preset.cardBg, preset.card]" />
              <span class="flex flex-1 flex-col gap-1">
                <span :class="preset.band" class="block h-1.5 rounded" />
                <span class="mt-1 block h-3 w-2/3 rounded" :class="[preset.cardBg, preset.card]" />
              </span>
            </span>
          </span>
          <span
            class="text-center text-3xs"
            :class="surface === preset.value ? 'font-medium text-foreground' : 'text-muted-foreground'"
          >
            {{ preset.label }}
          </span>
        </button>
      </div>
    </div>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.theme') }}</p>
      <UiSelect v-model="themePick" :options="themeOptions" compact class="w-44" />
    </div>
    <!-- Parked (2026-11-20): the tone/shadow dials came out of the
         form; their calibration now lives in style.css and
         HIERARCHY_DEFAULT (see the parked block in the script for
         what a revival restores).
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.chromeTone') }}</p>
      <div class="flex items-center gap-3">
        <UiSlider v-model="tonePick" :min="-100" :max="100" :step="5" class="w-40" />
        <span class="w-10 text-right font-mono text-2xs text-muted-foreground">
          {{ tonePick > 0 ? `+${tonePick}` : tonePick }}
        </span>
      </div>
    </div>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.shadowStrength') }}</p>
      <div class="flex items-center gap-3">
        <UiSlider v-model="shadowPick" :min="0" :max="100" :step="5" class="w-40" />
        <span class="w-10 text-right font-mono text-2xs text-muted-foreground">
          {{ shadowPick }}%
        </span>
      </div>
    </div>
    -->
    <!-- language rides the border the typography heading owns — the
         row reads as style's last, the line still splits the groups -->
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.language') }}</p>
      <div class="flex gap-1">
        <UiButton size="sm" :variant="locale === 'zh' ? 'primary' : 'default'" @click="setLocale('zh')">
          中文
        </UiButton>
        <UiButton size="sm" :variant="locale === 'en' ? 'primary' : 'default'" @click="setLocale('en')">
          English
        </UiButton>
      </div>
    </div>
    <p class="border-t border-border pt-4 text-xs font-medium text-foreground">
      {{ t('settings.typographySection') }}
    </p>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.scale') }}</p>
      <UiSelect v-model="scalePick" :options="scaleOptions" compact class="w-44" />
    </div>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.fontMono') }}</p>
      <UiSelect v-model="monoPick" :options="monoOption" compact class="w-44" />
    </div>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.fontSans') }}</p>
      <UiSelect v-model="sansPick" :options="sansOption" compact class="w-44" />
    </div>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.dataFontSize') }}</p>
      <div class="flex items-center gap-3">
        <UiSlider
          v-model="fontPick"
          :min="fontSteps[0]"
          :max="fontSteps[fontSteps.length - 1]"
          class="w-40"
        />
        <span class="w-10 text-right font-mono text-2xs text-muted-foreground">
          {{ fontPrefs.dataFontSize }}px
        </span>
      </div>
    </div>
  </div>
</template>
