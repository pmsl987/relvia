// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import UiCheckbox from './UiCheckbox.vue'
import UiFormField from './UiFormField.vue'
import UiInput from './UiInput.vue'
import UiSegmented from './UiSegmented.vue'
import UiSelect from './UiSelect.vue'

// The form row's label wiring: a named row generates the label and
// control ids and the shells attach them on their own roots (input
// shells via `for`/id, the radiogroup via aria-labelledby); an
// empty-label row wires nothing.

type Control = 'input' | 'segmented' | 'checkbox' | 'select'

const wrappers: VueWrapper[] = []

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
})

function host(label: string, control: Control): ReturnType<typeof defineComponent> {
  return defineComponent({
    components: { UiCheckbox, UiFormField, UiInput, UiSegmented, UiSelect },
    setup() {
      return () =>
        h(
          UiFormField,
          { label },
          {
            default: () => {
              if (control === 'input') return h(UiInput, { modelValue: '' })
              if (control === 'segmented') {
                return h(UiSegmented, {
                  modelValue: 'a',
                  options: [
                    { value: 'a', label: 'alpha' },
                    { value: 'b', label: 'beta' },
                  ],
                })
              }
              if (control === 'select') {
                return h(UiSelect, {
                  modelValue: '',
                  options: [
                    { value: 'a', label: 'alpha' },
                    { value: 'b', label: 'beta' },
                  ],
                })
              }
              return h(UiCheckbox, { modelValue: false }, { default: () => 'header' })
            },
          },
        )
    },
  })
}

describe('UiFormField label wiring', () => {
  it('a named row names its input-like shells — label for= matches the control id', () => {
    for (const control of ['input', 'checkbox', 'select'] as const) {
      const wrapper = mount(host('编码', control))
      wrappers.push(wrapper)
      const label = wrapper.find('label')
      const controlEl = wrapper.find(control === 'input' ? 'input' : 'button')
      expect(controlEl.attributes('id')).toBeTruthy()
      expect(label.attributes('for')).toBe(controlEl.attributes('id'))
    }
  })

  it('the radiogroup takes the label id as aria-labelledby', () => {
    const wrapper = mount(host('单元格类型', 'segmented'))
    wrappers.push(wrapper)
    const label = wrapper.find('label')
    const group = wrapper.find('[role="radiogroup"]')
    expect(group.attributes('aria-labelledby')).toBe(label.attributes('id'))
  })

  it('an empty-label row wires nothing', () => {
    const wrapper = mount(host('', 'input'))
    wrappers.push(wrapper)
    expect(wrapper.find('label').attributes('for')).toBeUndefined()
    expect(wrapper.find('input').attributes('id')).toBeUndefined()
  })
})
