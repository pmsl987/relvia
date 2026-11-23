import { onScopeDispose, ref, watch, type Ref } from 'vue'

/**
 * A boolean that turns true only after its source has stayed true
 * past the delay, and falls the moment the source does. The busy
 * paint's antidote: a load that finishes inside the window never
 * paints at all — a fast reload doesn't flash — while a slow one
 * shows its indicator about when the user starts to wonder.
 */
export function delayedTrue(source: Ref<boolean>, ms: number): Readonly<Ref<boolean>> {
  const delayed = ref(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  watch(
    source,
    (value) => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      if (!value) delayed.value = false
      else {
        timer = setTimeout(() => {
          timer = undefined
          delayed.value = true
        }, ms)
      }
    },
    { immediate: true },
  )
  onScopeDispose(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
  return delayed
}
