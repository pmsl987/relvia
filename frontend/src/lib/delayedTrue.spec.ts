import { describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { delayedTrue } from './delayedTrue'

describe('delayedTrue', () => {
  it('stays false through a burst that ends inside the window', async () => {
    vi.useFakeTimers()
    const source = ref(false)
    const delayed = delayedTrue(source, 200)
    source.value = true
    await nextTick()
    await vi.advanceTimersByTimeAsync(150)
    source.value = false
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(delayed.value).toBe(false)
    vi.useRealTimers()
  })

  it('turns true once the source outlives the window, false the moment it falls', async () => {
    vi.useFakeTimers()
    const source = ref(false)
    const delayed = delayedTrue(source, 200)
    source.value = true
    await nextTick()
    await vi.advanceTimersByTimeAsync(201)
    expect(delayed.value).toBe(true)
    source.value = false
    await nextTick()
    expect(delayed.value).toBe(false)
    vi.useRealTimers()
  })

  it('re-arms after falling — a new burst starts its own window', async () => {
    vi.useFakeTimers()
    const source = ref(false)
    const delayed = delayedTrue(source, 200)
    source.value = true
    await nextTick()
    await vi.advanceTimersByTimeAsync(100)
    source.value = false
    await nextTick()
    source.value = true
    await nextTick()
    await vi.advanceTimersByTimeAsync(150)
    expect(delayed.value).toBe(false)
    await vi.advanceTimersByTimeAsync(51)
    expect(delayed.value).toBe(true)
    vi.useRealTimers()
  })
})
