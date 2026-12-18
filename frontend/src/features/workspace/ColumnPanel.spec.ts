// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'
import zh from '@/locales/zh'
import ColumnPanel from './ColumnPanel.vue'

it('列面板的各个按钮独立触发操作，点击列名或行空白处才定位', async () => {
  const wrapper = mount(ColumnPanel, {
    props: {
      columns: [{ name: 'id', type: 'int', nullable: false, is_primary: true, comment: '' }],
      hiddenColumns: [],
      relationColumns: [],
      sort: null,
    },
    global: { plugins: [createI18n({ legacy: false, locale: 'zh', messages: { zh } })] },
  })
  const row = wrapper.get('[data-col-name="id"]')
  expect(wrapper.find('button button').exists()).toBe(false)
  for (const [title, event] of [
    [zh.headerMenu.hide, 'toggle'],
    [zh.headerMenu.freeze, 'pin'],
    [zh.headerMenu.sortAsc, 'sort'],
  ]) {
    await row.get(`button[title="${title}"] svg`).trigger('click')
    expect(wrapper.emitted(event)).toEqual([['id']])
  }
  expect(wrapper.emitted('locate')).toBeUndefined()

  await row.get('button:not([data-row-action])').trigger('click')
  await row.trigger('click')
  expect(wrapper.emitted('locate')).toEqual([['id'], ['id']])

  await wrapper.setProps({ hiddenColumns: ['id'] })
  expect(row.findAll('button')).toHaveLength(2)
  await row.get('button:not([data-row-action])').trigger('click')
  expect(wrapper.emitted('locate')).toHaveLength(3)
  wrapper.unmount()
})
