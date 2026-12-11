// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ExportWindow from './ExportWindow.vue'
import UiFileInput from '@/components/ui/UiFileInput.vue'
import { RpcError, isDesktop } from '@/api/rpc'
import { cancelQuery } from '@/api/query'
import { documentsDir } from '@/api/system'
import { exportToPath, openDownload } from '@/lib/exportRun'
import { i18n } from '@/lib/i18n'

// The R1 discipline under test: the footer moves only on the export
// call's own settle — a settled cancel returns to idle, and a cancel
// request settling while the run is still in flight must leave the
// running state and re-enable the Stop button.

// happy-dom's storage shim is not functional, and the i18n module
// reads localStorage at import time — stand in a minimal one before
// any import runs.
vi.hoisted(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    configurable: true,
  })
})

vi.mock('@/api/rpc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/rpc')>()
  return { ...actual, isDesktop: vi.fn(() => true) }
})
vi.mock('@/api/query', () => ({ cancelQuery: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/api/system', () => ({ documentsDir: vi.fn(async () => ({ dir: 'D:\\data' })) }))
vi.mock('@/lib/exportRun', () => ({
  assemblePath: (dir: string, fileName: string) => `${dir}\\${fileName}`,
  openDownload: vi.fn(),
  exportToPath: vi.fn(),
}))

const isDesktopMock = vi.mocked(isDesktop)
const cancelQueryMock = vi.mocked(cancelQuery)
const documentsDirMock = vi.mocked(documentsDir)
const exportToPathMock = vi.mocked(exportToPath)
const openDownloadMock = vi.mocked(openDownload)
// The dialog is async IPC — the mock must be too, or the window
// stores the Promise itself as the directory.
vi.mock('@wailsio/runtime', () => ({
  Dialogs: { OpenFile: vi.fn(async () => ['D:\\data']) },
}))

function mountWindow() {
  return mount(ExportWindow, {
    props: { connectionId: 'c1', schema: 'app', table: 'users', tabId: 'tab1' },
    global: { plugins: [i18n], stubs: { teleport: true } },
  })
}

function button(wrapper: ReturnType<typeof mountWindow>, label: string) {
  const found = wrapper.findAll('button').find((candidate) => candidate.text() === label)
  if (!found) throw new Error(`button ${label} not rendered`)
  return found
}

/** The desktop run waits for a directory; picking and typing is the
 *  real user path into the run (the pre-fill can always be
 *  overridden). */
async function startRun(wrapper: ReturnType<typeof mountWindow>): Promise<void> {
  await button(wrapper, 'Browse…').trigger('click')
  await flushPromises()
  await wrapper.findComponent(UiFileInput).find('input').setValue('demo')
  await button(wrapper, 'Export').trigger('click')
  await flushPromises()
}

describe('ExportWindow', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    isDesktopMock.mockReturnValue(true)
    cancelQueryMock.mockReset().mockResolvedValue(undefined)
    documentsDirMock.mockReset().mockResolvedValue({ dir: 'D:\\data' })
    exportToPathMock.mockReset()
    openDownloadMock.mockReset()
  })

  it('keeps the run alive and Stop clickable through a settled cancel, then moves on the settle', async () => {
    let rejectExport: ((error: RpcError) => void) | undefined
    exportToPathMock.mockImplementation(
      () =>
        new Promise<never>((_resolve, reject) => {
          rejectExport = reject
        }),
    )
    const wrapper = mountWindow()

    await startRun(wrapper)
    const stop = button(wrapper, 'Stop')
    expect(stop.attributes('disabled')).toBeUndefined()

    // The cancel request settles immediately — the export call is
    // still in flight, so the window stays in the running state and
    // Stop comes back for another try.
    await stop.trigger('click')
    await flushPromises()
    expect(cancelQueryMock).toHaveBeenCalledTimes(1)
    const stopAfter = button(wrapper, 'Stop')
    expect(stopAfter.attributes('disabled')).toBeUndefined()

    // The export settles as cancelled — the window returns to idle,
    // and a cancelled settle is not a failure.
    rejectExport?.(new RpcError('query.cancelled'))
    await flushPromises()
    expect(() => button(wrapper, 'Stop')).toThrow('not rendered')
    expect(wrapper.text()).not.toContain('Export failed:')
  })

  it('returns to idle without a failed row when the run settles as cancelled', async () => {
    exportToPathMock.mockRejectedValue(new RpcError('query.cancelled'))
    const wrapper = mountWindow()
    await startRun(wrapper)
    expect(wrapper.text()).not.toContain('Export failed:')
    expect(button(wrapper, 'Export').attributes('disabled')).toBeUndefined()
  })

  it('shows the failed row for a failed settle', async () => {
    exportToPathMock.mockRejectedValue(new RpcError('driver.query_failed'))
    const wrapper = mountWindow()
    await startRun(wrapper)
    expect(wrapper.text()).toContain('Export failed:')
    expect(button(wrapper, 'Export').attributes('disabled')).toBeUndefined()
  })

  it('the done row echoes the written path and rides in idle for the next run', async () => {
    exportToPathMock.mockResolvedValue({ count: 3, path: 'D:\\data\\users-1.csv' })
    const wrapper = mountWindow()
    await startRun(wrapper)
    expect(wrapper.text()).toContain('Exported 3 rows → D:\\data\\users-1.csv')
    // Done is a row, not a phase — the run button is back immediately
    // and a second run goes straight through.
    await button(wrapper, 'Export').trigger('click')
    await flushPromises()
    expect(exportToPathMock).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('Exported 3 rows → D:\\data\\users-1.csv')
  })

  it('the browser shell ships a pre-filled name, streams a temp file, and opens its download', async () => {
    isDesktopMock.mockReturnValue(false)
    exportToPathMock.mockResolvedValue({
      count: 5,
      path: '',
      download: '/export/download?token=t1',
    })
    const wrapper = mountWindow()
    // No directory step in the browser — the name row ships pre-filled
    // and editable; renaming rides the run's attachment name.
    expect(() => button(wrapper, 'Browse…')).toThrow('not rendered')
    await wrapper.findComponent(UiFileInput).find('input').setValue('report')
    await button(wrapper, 'Export').trigger('click')
    await flushPromises()
    expect(exportToPathMock).toHaveBeenCalledTimes(1)
    const target = exportToPathMock.mock.calls[0][1]
    expect(target.path).toBe('')
    expect(target.filename).toBe('report.csv')
    expect(openDownloadMock).toHaveBeenCalledWith('/export/download?token=t1')
    expect(wrapper.text()).toContain('Exported 5 rows → report.csv')
    expect(button(wrapper, 'Export').attributes('disabled')).toBeUndefined()
  })

  it('the desktop ships pre-filled from the OS documents dir and runs without a pick', async () => {
    exportToPathMock.mockResolvedValue({ count: 2, path: 'D:\\data\\app_users.csv' })
    const wrapper = mountWindow()
    await flushPromises()
    // The pre-fill arms the run: the resolved documents dir on the
    // directory line, the generated base name in the field.
    expect(wrapper.findComponent(UiFileInput).find('input').element.value).toBe('app_users')
    expect(wrapper.findComponent(UiFileInput).text()).toContain('D:\\data')
    expect(button(wrapper, 'Export').attributes('disabled')).toBeUndefined()
    await button(wrapper, 'Export').trigger('click')
    await flushPromises()
    const target = exportToPathMock.mock.calls[0][1]
    expect(target.path).toBe('D:\\data\\app_users.csv')
  })

  it('a failed documents-dir lookup keeps the manual flow gated', async () => {
    documentsDirMock.mockRejectedValueOnce(new RpcError('rpc.unknown_method'))
    exportToPathMock.mockResolvedValue({ count: 1, path: 'D:\\data\\demo.csv' })
    const wrapper = mountWindow()
    await flushPromises()
    // The lookup failure arms nothing: no dir, no run — Browse and a
    // typed name are the path in, exactly as without a default.
    expect(button(wrapper, 'Export').attributes('disabled')).toBeDefined()
    await button(wrapper, 'Browse…').trigger('click')
    await flushPromises()
    await wrapper.findComponent(UiFileInput).find('input').setValue('demo')
    await button(wrapper, 'Export').trigger('click')
    await flushPromises()
    expect(exportToPathMock).toHaveBeenCalledTimes(1)
  })

  it('the xlsx axis swaps the csv options for cell typing', async () => {
    exportToPathMock.mockResolvedValue({ count: 4, path: 'D:\\data\\users.xlsx' })
    const wrapper = mountWindow()
    await button(wrapper, 'Browse…').trigger('click')
    await flushPromises()
    await wrapper.findComponent(UiFileInput).find('input').setValue('demo')
    // The axes are painted segments over sr-only radios - the radio,
    // not a button, is the interactive element.
    await wrapper.find('input[value="xlsx"]').setValue()
    // The csv-only controls leave; the cell-typing axis takes their
    // place.
    expect(wrapper.text()).not.toContain('Delimiter')
    expect(wrapper.text()).toContain('Cell values')
    await wrapper.find('input[value="text"]').setValue()
    await button(wrapper, 'Export').trigger('click')
    await flushPromises()
    expect(exportToPathMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ conn_id: 'c1' }),
      'xlsx',
      { xlsx: { cellType: 'text' } },
      expect.anything(),
    )
  })

  it('the sql axis carries the INSERT semantics and unlocks the format', async () => {
    exportToPathMock.mockResolvedValue({ count: 6, path: 'D:\\data\\users.sql' })
    const wrapper = mountWindow()
    await button(wrapper, 'Browse…').trigger('click')
    await flushPromises()
    await wrapper.findComponent(UiFileInput).find('input').setValue('demo')
    await wrapper.find('input[value="sql"]').setValue()
    // The axis is live: no planned tag on the sql segment.
    expect(wrapper.text()).not.toContain('planned')
    expect(wrapper.text()).toContain('Insert verb')
    // The defaults run as insert with the server defaults.
    await button(wrapper, 'Export').trigger('click')
    await flushPromises()
    expect(exportToPathMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ conn_id: 'c1' }),
      'sql',
      { sql: { insertVerb: 'insert', batchRows: 100, ddl: false } },
      expect.anything(),
    )

    // A non-default verb, a typed batch, and the DDL flag ride the
    // next run.
    await wrapper.find('input[value="replace"]').setValue()
    const batchField = wrapper.find('input[placeholder="100"]')
    await batchField.setValue('250')
    await wrapper.find('input[type="checkbox"]').setValue()
    await button(wrapper, 'Export').trigger('click')
    await flushPromises()
    expect(exportToPathMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ conn_id: 'c1' }),
      'sql',
      { sql: { insertVerb: 'replace', batchRows: 250, ddl: true } },
      expect.anything(),
    )
  })
})
