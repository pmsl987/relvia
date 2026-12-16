// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import type { ColumnMeta } from '@/api/metadata'

// happy-dom's localStorage clashes with the runner's file-backed one;
// the stub pins the locale and answers null for every other key.
vi.stubGlobal('localStorage', {
  getItem: (key: string) => (key === 'relvia.locale' ? 'zh' : null),
  setItem: () => {},
  removeItem: () => {},
})

const { i18n } = await import('@/lib/i18n')
const { default: FilterBar } = await import('./FilterBar.vue')

// The bar's boundary against the Combobox primitive: the field text is
// the host's, and the primitive must never rewrite it.

const columns: ColumnMeta[] = [
  { name: 'id', type: 'int', nullable: false, is_primary: true, comment: '' },
  { name: 'price', type: 'decimal', nullable: true, is_primary: false, comment: '' },
]

const wrappers: VueWrapper[] = []

function mountBar(text: string): VueWrapper {
  // attachTo: the primitive's Enter entry guards on the highlighted
  // row's isConnected — a detached mount turns Enter into a no-op.
  const wrapper = mount(FilterBar, {
    attachTo: document.body,
    props: { text, columns, relationColumns: [] },
    global: { plugins: [i18n] },
  })
  wrappers.push(wrapper)
  return wrapper
}

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
})

describe('FilterBar', () => {
  it('a bar mounted over an existing WHERE keeps the text', async () => {
    const wrapper = mountBar('price > 100')
    await flushPromises()
    const input = wrapper.find('input')
    expect((input.element as HTMLInputElement).value).toBe('price > 100')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(wrapper.emitted('run')?.[0]).toEqual(['price > 100'])
  })

  it('an empty field focused open runs on Enter — the auto-parked first row is not an accept', async () => {
    const wrapper = mountBar('')
    await flushPromises()
    const input = wrapper.find('input')
    await input.trigger('focus')
    await flushPromises()
    // the walk is live: the primitive parked its cursor on the first row
    const parked = wrapper.find('[data-highlighted]')
    expect(parked.exists()).toBe(true)
    expect(parked.text()).toContain('id')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(wrapper.emitted('run')?.[0]).toEqual([''])
    // no column spliced in, whatever path the primitive's cursor took
    expect((input.element as HTMLInputElement).value).toBe('')
  })

  it('a walked-to row still accepts on Enter — only the parked first row runs', async () => {
    const wrapper = mountBar('')
    await flushPromises()
    const input = wrapper.find('input')
    await input.trigger('focus')
    await flushPromises()
    await input.trigger('keydown', { key: 'ArrowDown' })
    await flushPromises()
    expect(wrapper.find('[data-highlighted]').text()).toContain('price')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(wrapper.emitted('run')).toBeUndefined()
    expect((input.element as HTMLInputElement).value).toBe('price')
  })

  it('a pick during an interrupted IME composition unwedges input edits', async () => {
    const wrapper = mountBar('')
    await flushPromises()
    const input = wrapper.find('input')
    const el = input.element as HTMLInputElement
    await input.trigger('focus')
    await flushPromises()
    // the IME opens a composition; the pick below aborts it — Chromium
    // drops the composition without a compositionend
    el.dispatchEvent(new CompositionEvent('compositionstart'))
    el.value = 'pri'
    await input.trigger('input')
    await flushPromises()
    // pointer pick mid-composition: splice replaces the DOM value
    const row = wrapper.findAll('[role="option"]').find((node) => node.text().includes('price'))
    await row!.trigger('click', { detail: 1 })
    await flushPromises()
    expect(el.value).toBe('price')
    // the unwedge: real edits reach the draft and stay
    el.value = 'pric'
    await input.trigger('input')
    await flushPromises()
    expect(el.value).toBe('pric')
    el.value = 'pr'
    await input.trigger('input')
    await flushPromises()
    expect(el.value).toBe('pr')
  })
})
