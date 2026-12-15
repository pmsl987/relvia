// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ExportWindow from './ExportWindow.vue'
import UiFileInput from '@/components/ui/UiFileInput.vue'
import UiReadoutBar from '@/components/ui/UiReadoutBar.vue'
import { RpcError, isDesktop } from '@/api/rpc'
import { cancelQuery, exportProgress } from '@/api/query'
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
vi.mock('@/api/query', () => ({
  cancelQuery: vi.fn().mockResolvedValue(undefined),
  exportProgress: vi.fn(async () => ({ rows_written: 0, running: true })),
}))
vi.mock('@/api/system', () => ({ documentsDir: vi.fn(async () => ({ dir: 'D:\\data' })) }))
vi.mock('@/lib/exportRun', () => ({
  assemblePath: (dir: string, fileName: string) => `${dir}\\${fileName}`,
  openDownload: vi.fn(),
  exportToPath: vi.fn(),
}))

const isDesktopMock = vi.mocked(isDesktop)
const cancelQueryMock = vi.mocked(cancelQuery)
const exportProgressMock = vi.mocked(exportProgress)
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

/** The segmented axes: painted reka radio items — the button, not an
 *  input, is the interactive element; groups and items are addressed
 *  by their option order (the format group rides first). */
function radio(wrapper: ReturnType<typeof mountWindow>, group: number, item: number) {
  const items = wrapper.findAll('[role="radiogroup"]')[group]?.findAll('[role="radio"]')
  if (!items || !items[item]) throw new Error(`radio ${group}/${item} not rendered`)
  return items[item]
}

/** The name field: the last input of the file rows (the directory
 *  field rides first when the shell shows it). */
function nameField(wrapper: ReturnType<typeof mountWindow>) {
  const inputs = wrapper.findComponent(UiFileInput).findAll('input')
  return inputs[inputs.length - 1]
}

/** The resident line's text: the readout is a readonly input — its
 *  content rides the value, never a text node. */
function readoutValue(wrapper: ReturnType<typeof mountWindow>): string {
  return wrapper.findComponent(UiReadoutBar).find('input').element?.value ?? ''
}

/** The desktop run waits for a directory; picking and typing is the
 *  real user path into the run (the pre-fill can always be
 *  overridden). */
async function startRun(wrapper: ReturnType<typeof mountWindow>): Promise<void> {
  await button(wrapper, 'Browse…').trigger('click')
  await flushPromises()
  await nameField(wrapper).setValue('D:\\data\\demo.csv')
  await button(wrapper, 'Export').trigger('click')
  await flushPromises()
}

describe('ExportWindow', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    isDesktopMock.mockReturnValue(true)
    cancelQueryMock.mockReset().mockResolvedValue(undefined)
    documentsDirMock.mockReset().mockResolvedValue({ dir: 'D:\\data' })
    exportProgressMock.mockReset().mockResolvedValue({ rows_written: 0, running: true })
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
    // The run holds the target: the destination row locks while the
    // stream writes.
    expect(wrapper.findComponent(UiFileInput).find('input').attributes('disabled')).toBeDefined()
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
    expect(readoutValue(wrapper)).toContain('Export failed:')
    expect(button(wrapper, 'Export').attributes('disabled')).toBeUndefined()
  })

  it('the done row echoes the written path and rides in idle for the next run', async () => {
    exportToPathMock.mockResolvedValue({ count: 3, path: 'D:\\data\\users-1.csv' })
    const wrapper = mountWindow()
    await startRun(wrapper)
    expect(readoutValue(wrapper)).toContain('Exported 3 rows → D:\\data\\users-1.csv')
    // Done is a row, not a phase — the run button is back immediately
    // and a second run goes straight through.
    await button(wrapper, 'Export').trigger('click')
    await flushPromises()
    expect(exportToPathMock).toHaveBeenCalledTimes(2)
    expect(readoutValue(wrapper)).toContain('Exported 3 rows → D:\\data\\users-1.csv')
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
    await nameField(wrapper).setValue('report')
    await button(wrapper, 'Export').trigger('click')
    await flushPromises()
    expect(exportToPathMock).toHaveBeenCalledTimes(1)
    const target = exportToPathMock.mock.calls[0][1]
    expect(target.path).toBe('')
    expect(target.filename).toBe('report.csv')
    expect(openDownloadMock).toHaveBeenCalledWith('/export/download?token=t1')
    expect(readoutValue(wrapper)).toContain('Exported 5 rows → report.csv')
    expect(button(wrapper, 'Export').attributes('disabled')).toBeUndefined()
  })

  it('the desktop ships pre-filled from the OS documents dir and runs without a pick', async () => {
    exportToPathMock.mockResolvedValue({ count: 2, path: 'D:\\data\\app_users.csv' })
    const wrapper = mountWindow()
    await flushPromises()
    // The pre-fill arms the run: the field carries the composed full
    // path — resolved documents dir plus the generated name.
    expect(nameField(wrapper).element.value).toBe('D:\\data\\app_users.csv')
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
    await nameField(wrapper).setValue('D:\\data\\demo.csv')
    await button(wrapper, 'Export').trigger('click')
    await flushPromises()
    expect(exportToPathMock).toHaveBeenCalledTimes(1)
  })

  it('a typed path splits at the last separator; the extension follows the format', async () => {
    exportToPathMock.mockResolvedValue({ count: 1, path: 'D:\\other\\demo.csv' })
    const wrapper = mountWindow()
    await flushPromises()
    // The tail without an extension is the base; the csv suffix
    // rides the assemble, so the run writes demo.csv.
    await nameField(wrapper).setValue('D:\\other\\demo')
    await button(wrapper, 'Export').trigger('click')
    await flushPromises()
    let target = exportToPathMock.mock.calls[0][1]
    expect(target.path).toBe('D:\\other\\demo.csv')
    // An uppercase pasted extension sheds the same way — no doubled
    // suffix under the axis.
    await nameField(wrapper).setValue('D:\\other\\DEMO.CSV')
    await button(wrapper, 'Export').trigger('click')
    await flushPromises()
    target = exportToPathMock.mock.calls[1][1]
    expect(target.path).toBe('D:\\other\\DEMO.csv')
  })

  it('the running line carries the live rows written and the settle stops the poll', async () => {
    vi.useFakeTimers()
    let settleExport!: (value: { count: number; path: string; download?: string }) => void
    exportToPathMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          settleExport = resolve
        }),
    )
    const wrapper = mountWindow()
    await startRun(wrapper)
    // The poll feeds the running line alone: half a second in, the
    // counter shows what export_progress last read.
    exportProgressMock.mockResolvedValue({ rows_written: 42, running: true })
    await vi.advanceTimersByTimeAsync(500)
    expect(wrapper.findComponent(UiReadoutBar).find('input').element.value).toContain('42')
    // The settled return is the authority — the poll stops and the
    // done readout replaces the line.
    settleExport({ count: 43, path: 'D:\\data\\app_users.csv' })
    await flushPromises()
    expect(wrapper.findComponent(UiReadoutBar).find('input').element.value).toContain(
      'Exported 43 rows',
    )
    expect(exportProgressMock).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('the readout line is resident and carries the done path without a new row', async () => {
    exportToPathMock.mockResolvedValue({ count: 2, path: 'D:\\data\\app_users.csv' })
    const wrapper = mountWindow()
    // The pre-fill rides an async lookup — wait for it before the
    // click, or the run's guard refuses an unarmed name.
    await flushPromises()
    // The line renders before any run — an empty readout, never a
    // bar that appears with the event.
    expect(wrapper.findComponent(UiReadoutBar).exists()).toBe(true)
    await button(wrapper, 'Export').trigger('click')
    await flushPromises()
    expect(readoutValue(wrapper)).toContain(
      'Exported 2 rows → D:\\data\\app_users.csv',
    )
  })

  it('the xlsx axis swaps the csv options for cell typing', async () => {
    exportToPathMock.mockResolvedValue({ count: 4, path: 'D:\\data\\users.xlsx' })
    const wrapper = mountWindow()
    await button(wrapper, 'Browse…').trigger('click')
    await flushPromises()
    await nameField(wrapper).setValue('D:\\data\\demo.csv')
    await radio(wrapper, 0, 1).trigger('click')
    // The csv-only controls leave; the cell-typing axis takes their
    // place.
    expect(wrapper.text()).not.toContain('Delimiter')
    expect(wrapper.text()).toContain('Cell values')
    await radio(wrapper, 1, 1).trigger('click')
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
    await nameField(wrapper).setValue('D:\\data\\demo.csv')
    await radio(wrapper, 0, 2).trigger('click')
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
    await radio(wrapper, 1, 2).trigger('click')
    const batchField = wrapper.find('input[placeholder="100"]')
    await batchField.setValue('250')
    await wrapper.find('[role="checkbox"]').trigger('click')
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
