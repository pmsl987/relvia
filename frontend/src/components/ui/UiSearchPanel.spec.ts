// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import type { SearchItem } from './UiSearchPanel.vue'

// happy-dom's localStorage clashes with the runner's file-backed one;
// the stub pins the locale and answers null for every other key.
vi.stubGlobal('localStorage', {
  getItem: (key: string) => (key === 'relvia.locale' ? 'zh' : null),
  setItem: () => {},
  removeItem: () => {},
})

const { i18n } = await import('@/lib/i18n')
const { default: UiSearchPanel } = await import('./UiSearchPanel.vue')

// The panel's hand-written glue on top of the Combobox primitive: a
// run reads the flushed list (Enter can land inside the debounce
// window), and a keepOpen entry continues the session in place.

const corpus: SearchItem[] = [
  { id: 'cmd:zeta', title: 'zeta', group: '命令', sourceId: 'commands' },
  { id: 'conn:1', title: 'alpha', group: '连接', sourceId: 'connections' },
  { id: 'conn:2', title: 'alpha-two', group: '连接', keepOpen: true, sourceId: 'connections' },
]

const wrappers: VueWrapper[] = []

function mountPanel(items: SearchItem[] = corpus): VueWrapper {
  const wrapper = mount(UiSearchPanel, {
    props: { open: true, items },
    global: { plugins: [i18n] },
  })
  wrappers.push(wrapper)
  return wrapper
}

/** The panel teleports to body — the input and the rows are read
 *  through the document, not the wrapper subtree. */
function panelInput(): DOMWrapper<HTMLInputElement> {
  const el = document.body.querySelector('input')
  if (!el) throw new Error('the panel input not found')
  return new DOMWrapper<HTMLInputElement>(el)
}

function optionRows(): DOMWrapper<Element>[] {
  return [...document.body.querySelectorAll('[role="option"]')].map(
    (el) => new DOMWrapper(el),
  )
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(async () => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
  // Drain the debounced filter before the next test reopens the panel.
  await vi.advanceTimersByTimeAsync(300)
  await flushPromises()
  vi.useRealTimers()
})

describe('UiSearchPanel', () => {
  it('Enter inside the debounce window runs the flushed list, not the stale row', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    const input = panelInput()
    // The walk's cursor sits on the corpus-order first entry; typing
    // arms the debounce (120 ms), and Enter lands before it fires.
    await input.setValue('alp')
    await input.trigger('keydown', { key: 'Enter' })
    const run = wrapper.emitted('run')?.[0]?.[0] as SearchItem | undefined
    expect(run?.id).toBe('conn:1') // alpha — the flush's top-ranked entry
  })

  it('a keepOpen entry runs without closing the panel', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    const row = optionRows().find((row) => row.text().includes('alpha-two'))
    if (!row) throw new Error('the keepOpen row not found')
    await row.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('run')).toHaveLength(1)
    expect(wrapper.emitted('close')).toBeUndefined()
  })

  it('a click runs the clicked entry even inside the debounce window', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    await panelInput().setValue('alp')
    // The clicked row is visible from the pre-flush list; the run must
    // carry it, not the flush's re-ranked top entry.
    const row = optionRows().find((row) => row.text().includes('zeta'))
    if (!row) throw new Error('the zeta row not found')
    await row.trigger('click')
    await flushPromises()
    const run = wrapper.emitted('run')?.[0]?.[0] as SearchItem | undefined
    expect(run?.id).toBe('cmd:zeta')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})
