// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiWindow from './UiWindow.vue'

// The window shell owns the corner X and Escape; closable=false must
// silence both while the window's work is in progress.

function pressEscape(): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
}

describe('UiWindow', () => {
  it('closes through the corner X and Escape by default', async () => {
    const wrapper = mount(UiWindow, {
      props: { title: 'Export' },
      global: { stubs: { teleport: true } },
    })
    const closeButton = wrapper.find('button')
    await closeButton.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    pressEscape()
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('close')).toHaveLength(2)
    expect(closeButton.attributes('disabled')).toBeUndefined()
  })

  it('silences the X and Escape while not closable', async () => {
    const wrapper = mount(UiWindow, {
      props: { title: 'Export', closable: false },
      global: { stubs: { teleport: true } },
    })
    const closeButton = wrapper.find('button')
    await closeButton.trigger('click')
    pressEscape()
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('close')).toBeUndefined()
    expect(closeButton.attributes('disabled')).toBeDefined()
  })
})
