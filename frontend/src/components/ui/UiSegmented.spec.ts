// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiSegmented from './UiSegmented.vue'

// The segmented control's contract: one selection with every option
// visible, reka radio items carrying the semantics, hints riding
// along, and disabled options staying inert.

const OPTIONS = [
  { value: 'a', label: 'alpha', hint: '12' },
  { value: 'b', label: 'beta' },
  { value: 'c', label: 'gamma', disabled: true },
]

describe('UiSegmented', () => {
  it('paints the selected segment and marks its radio checked', () => {
    const wrapper = mount(UiSegmented, { props: { modelValue: 'a', options: OPTIONS } })
    const radios = wrapper.findAll('[role="radio"]')
    expect(radios[0].attributes('aria-checked')).toBe('true')
    expect(radios[1].attributes('aria-checked')).toBe('false')
    expect(wrapper.text()).toContain('alpha')
  })

  it('renders hints alongside labels', () => {
    const wrapper = mount(UiSegmented, { props: { modelValue: 'a', options: OPTIONS } })
    expect(wrapper.text()).toContain('12')
  })

  it('emits the picked value through the radio item', async () => {
    const wrapper = mount(UiSegmented, { props: { modelValue: 'a', options: OPTIONS } })
    await wrapper.findAll('[role="radio"]')[1].trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['b'])
  })

  it('marks a disabled option inert without muting the rest', () => {
    const wrapper = mount(UiSegmented, { props: { modelValue: 'a', options: OPTIONS } })
    const radios = wrapper.findAll('[role="radio"]')
    expect(radios[2].attributes('disabled')).toBeDefined()
    expect(radios[0].attributes('disabled')).toBeUndefined()
  })

  it('whole-control disabled mutes every radio', () => {
    const wrapper = mount(UiSegmented, {
      props: { modelValue: 'a', options: OPTIONS, disabled: true },
    })
    for (const radio of wrapper.findAll('[role="radio"]')) {
      expect(radio.attributes('disabled')).toBeDefined()
    }
  })

  it('renders each control as its own radiogroup', () => {
    const first = mount(UiSegmented, { props: { modelValue: 'a', options: OPTIONS } })
    const second = mount(UiSegmented, { props: { modelValue: 'a', options: OPTIONS } })
    const firstGroup = first.find('[role="radiogroup"]')
    const secondGroup = second.find('[role="radiogroup"]')
    expect(firstGroup.exists()).toBe(true)
    expect(secondGroup.exists()).toBe(true)
    expect(firstGroup.element).not.toBe(secondGroup.element)
  })

  it('lets options flow to further rows under wrap', () => {
    const wrapper = mount(UiSegmented, {
      props: { modelValue: 'a', options: OPTIONS, wrap: true },
    })
    expect(wrapper.find('.flex-wrap').exists()).toBe(true)
    expect(wrapper.findAll('[role="radio"]')[0].classes()).toContain('shrink-0')
  })
})
