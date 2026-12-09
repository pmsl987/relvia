// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UiFileInput from './UiFileInput.vue'

// The file input's contract: name, directory, and the caller's action
// label on one row; the change event leaving through the button; and
// an empty state that keeps the row's line boxes.

describe('UiFileInput', () => {
  it('renders name, directory, and the action label', () => {
    const wrapper = mount(UiFileInput, {
      props: { name: 'a.csv', dir: 'D:\\data', actionLabel: 'Change…' },
    })
    expect(wrapper.text()).toContain('a.csv')
    expect(wrapper.text()).toContain('D:\\data')
    expect(wrapper.text()).toContain('Change…')
  })

  it('emits change from the action button', async () => {
    const wrapper = mount(UiFileInput, {
      props: { name: 'a.csv', dir: 'D:\\data', actionLabel: 'Change…' },
    })
    await wrapper.find('button').trigger('click')
    expect(wrapper.emitted('change')).toHaveLength(1)
  })

  it('shows the placeholder while no file is chosen', () => {
    const wrapper = mount(UiFileInput, {
      props: { name: '', placeholder: 'no file chosen', actionLabel: 'Choose…' },
    })
    expect(wrapper.text()).toContain('no file chosen')
    expect(wrapper.text()).toContain('Choose…')
  })

  it('keeps both line boxes when name and directory are empty', () => {
    const wrapper = mount(UiFileInput, {
      props: { name: '', dir: '', placeholder: '', actionLabel: 'Choose…' },
    })
    const lines = wrapper.findAll('span.truncate')
    expect(lines).toHaveLength(2)
    for (const line of lines) {
      // the box-keeping space (text() would trim it away)
      expect(line.element.textContent).toHaveLength(1)
    }
  })

  it('editable: the name line is a field emitting update:name', async () => {
    const wrapper = mount(UiFileInput, {
      props: { name: 'run_01', dir: 'D:\\data', actionLabel: 'Change…', editable: true, suffix: '.csv' },
    })
    const input = wrapper.find('input:not([type="checkbox"])')
    expect((input.element as HTMLInputElement).value).toBe('run_01')
    expect(wrapper.text()).toContain('.csv')
    await input.setValue('run_02')
    expect(wrapper.emitted('update:name')?.[0]).toEqual(['run_02'])
  })

  it('read-only: the name line is text, no field', () => {
    const wrapper = mount(UiFileInput, {
      props: { name: 'a.csv', dir: 'D:\\data', actionLabel: 'Change…' },
    })
    expect(wrapper.find('input:not([type="checkbox"])').exists()).toBe(false)
  })
})
