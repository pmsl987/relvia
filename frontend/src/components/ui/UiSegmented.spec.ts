// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiSegmented from './UiSegmented.vue'

// The segmented control's contract: one selection with every option
// visible, native radios carrying the semantics, hints riding along,
// and disabled options staying inert.

const OPTIONS = [
  { value: 'a', label: 'alpha', hint: '12' },
  { value: 'b', label: 'beta' },
  { value: 'c', label: 'gamma', disabled: true },
]

describe('UiSegmented', () => {
  it('paints the selected segment and marks its radio checked', () => {
    const wrapper = mount(UiSegmented, { props: { modelValue: 'a', options: OPTIONS } })
    const radios = wrapper.findAll('input[type="radio"]')
    expect((radios[0].element as HTMLInputElement).checked).toBe(true)
    expect((radios[1].element as HTMLInputElement).checked).toBe(false)
    expect(wrapper.text()).toContain('alpha')
  })

  it('renders hints alongside labels', () => {
    const wrapper = mount(UiSegmented, { props: { modelValue: 'a', options: OPTIONS } })
    expect(wrapper.text()).toContain('12')
  })

  it('emits the picked value through the native radio', async () => {
    const wrapper = mount(UiSegmented, { props: { modelValue: 'a', options: OPTIONS } })
    await wrapper.findAll('input[type="radio"]')[1].setValue(true)
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['b'])
  })

  it('marks a disabled option inert without muting the rest', () => {
    const wrapper = mount(UiSegmented, { props: { modelValue: 'a', options: OPTIONS } })
    const radios = wrapper.findAll('input[type="radio"]')
    expect(radios[2].attributes('disabled')).toBeDefined()
    expect(radios[0].attributes('disabled')).toBeUndefined()
  })

  it('whole-control disabled mutes every radio', () => {
    const wrapper = mount(UiSegmented, {
      props: { modelValue: 'a', options: OPTIONS, disabled: true },
    })
    for (const radio of wrapper.findAll('input[type="radio"]')) {
      expect(radio.attributes('disabled')).toBeDefined()
    }
  })

  it('groups its radios under one per-instance name', () => {
    const first = mount(UiSegmented, { props: { modelValue: 'a', options: OPTIONS } })
    const second = mount(UiSegmented, { props: { modelValue: 'a', options: OPTIONS } })
    const firstName = first.findAll('input[type="radio"]')[0].attributes('name')
    const secondName = second.findAll('input[type="radio"]')[0].attributes('name')
    expect(firstName).toBeTruthy()
    expect(firstName).not.toBe(secondName)
  })

  it('lets options flow to further rows under wrap', () => {
    const wrapper = mount(UiSegmented, {
      props: { modelValue: 'a', options: OPTIONS, wrap: true },
    })
    expect(wrapper.find('.flex-wrap').exists()).toBe(true)
    expect(wrapper.find('label').classes()).toContain('shrink-0')
  })
})
