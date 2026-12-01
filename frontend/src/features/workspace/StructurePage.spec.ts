// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h } from 'vue'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import type { StructureTab } from '@/stores/workspace'
import type { ColumnMeta } from '@/api/metadata'
import type { StructurePlan } from '@/api/structure'

// happy-dom's localStorage clashes with the runner's file-backed one;
// the stub also pins the locale (the assertions read zh strings).
vi.stubGlobal('localStorage', {
  getItem: () => 'zh',
  setItem: () => {},
  removeItem: () => {},
})

const { i18n } = await import('@/lib/i18n')
const { default: StructurePage } = await import('./StructurePage.vue')

/**
 * The structure page's write-verb wiring: UI entry → session action →
 * visible gate state. The coverage standard (three axes):
 *
 * 1. The write-verb inventory (the fields facet's verbs here; one
 *    main-path anchor each — a proof the wire connects).
 * 2. Every entry guard the verb actually has, one case each, written
 *    first — a write verb's danger lives in its guards ("able when it
 *    should not be"), not in the happy path. Guards shared by many
 *    verbs (editLocked, surfaceLocked) get one representative case,
 *    not one per verb.
 * 3. Bug sentinels: every fixed bug adds one case.
 *
 * Not covered here (their own layers): session semantics (the
 * composable's headless spec), server plan/apply semantics (the Go
 * tests), geometry (no layout engine in memory), read projections.
 *
 * The mocks: MSW intercepts /rpc at the HTTP boundary — the api
 * wrappers and the sessions run for real; only the responses are
 * fixtures typed as the wire shapes. The Grid renders as a stub (the
 * virtual scroller has no layout in memory); its expose carries the
 * host contract the machine reads through the engine (editBlocked,
 * focusDisplay, ...) so the driving surface stays the machine's own —
 * clickCell / cellKeydown / editInput, the same entry points the
 * machine's spec uses.
 */

const liveColumns: ColumnMeta[] = [
  { name: 'id', type: 'int', nullable: false, is_primary: true, comment: '' },
  { name: 'label', type: 'varchar(50)', nullable: true, is_primary: false, comment: '' },
  { name: 'gen', type: 'int', nullable: true, is_primary: false, comment: '' },
]

const emptyPlan: StructurePlan = { statements: [], worst_tier: 'instant', confirm_hash: 'hash-1' }

const captured = { plans: [] as Record<string, unknown>[], applies: [] as Record<string, unknown>[] }

const server = setupServer(
  http.post('*/rpc', async ({ request }) => {
    const body = (await request.json()) as { method: string; params: Record<string, unknown> }
    if (body.method === 'metadata.columns') {
      return HttpResponse.json({ ok: true, data: liveColumns })
    }
    if (body.method === 'metadata.table_info') {
      return HttpResponse.json({
        ok: true,
        data: { properties: [], indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }] },
      })
    }
    if (body.method === 'structure.plan') {
      captured.plans.push(body.params)
      return HttpResponse.json({ ok: true, data: emptyPlan })
    }
    if (body.method === 'structure.apply') {
      captured.applies.push(body.params)
      return HttpResponse.json({ ok: true, data: { statuses: [], applied: 0 } })
    }
    return HttpResponse.json({ ok: false, error: { code: 'rpc.unknown_method' } })
  }),
)

const tab: StructureTab = {
  kind: 'structure',
  id: 'structure:c:s.t',
  connectionId: 'c',
  schema: 's',
  table: 't',
}

/** The Grid's stand-in: no scroller in memory, but the expose carries
 *  the host contract the machine reads through the engine — the
 *  checkbox and icon columns act directly (editBlocked), the display
 *  reads answer from the rows. */
const GridStub = defineComponent({
  name: 'GridStub',
  props: {
    columns: { type: Array, default: () => [] },
    rows: { type: Array, default: () => [] },
  },
  setup(props, { expose }) {
    expose({
      viewport: null,
      headerHeight: '2rem',
      revealRow: () => {},
      breatheRow: () => {},
      slideRows: () => {},
      selectEditValue: () => {},
      clearFocus: () => {},
      stageEditValue: () => {},
      focusEditInput: () => {},
      focusViewport: () => {},
      scrollBy: () => {},
      scrollCellIntoView: () => {},
      editBlurExcused: () => false,
      resolveEdit: (_column: number, text: string) => text,
      ghostColumn: () => null,
      hoveredRow: () => -1,
      displayOrder: () => [],
      slotVisible: () => true,
      viewportRows: () => 0,
      viewportRect: () => null,
      topRenderedRow: () => -1,
      revealedColumn: () => null,
      hitTest: () => null,
      editBlocked: (column: number, row: number | null) => {
        void row
        const name = (props.columns as Array<{ name: string }> | undefined)?.[column]?.name
        return name === 'Key' || name === 'Null'
      },
      focusDisplay: (row: number, column: number) =>
        String((props.rows as unknown[][] | undefined)?.[row]?.[column] ?? ''),
    })
    return () => h('div', { class: 'grid-stub' })
  },
})

async function mountPage(): Promise<VueWrapper> {
  setActivePinia(createPinia())
  const wrapper = mount(StructurePage, {
    props: { tab },
    global: {
      plugins: [i18n],
      stubs: {
        Grid: GridStub,
        SqlTextView: { template: '<div class="sql-stub" />' },
      },
    },
  })
  await flushPromises()
  return wrapper
}

interface Machine {
  clickCell(event: MouseEvent, row: number, column: number): void
  cellKeydown(event: KeyboardEvent): void
  editInput(event: Event): void
}

/** The fields grid's machine, through the page's setup state: the
 *  driving surface its own spec uses. */
function machineOf(wrapper: VueWrapper): Machine {
  return (wrapper.vm.$ as unknown as { setupState: { fieldsGrid: { handlers: Machine } } })
    .setupState.fieldsGrid.handlers
}

function mouse(): MouseEvent {
  return {
    button: 0,
    buttons: 1,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    target: { closest: () => null },
    preventDefault: () => {},
  } as unknown as MouseEvent
}

function key(keyName: string): KeyboardEvent {
  return { key: keyName, preventDefault: () => {} } as unknown as KeyboardEvent
}

function textInput(value: string): Event {
  return { target: { value } } as unknown as Event
}

/** The verb bar's button by its label text. */
function verbButton(wrapper: VueWrapper, label: string) {
  return wrapper.findAll('button').find((button) => button.text().includes(label))
}

/** The staged-count readout: visible iff the draft holds changes. */
function changesSpan(wrapper: VueWrapper) {
  return wrapper.findAll('span').find((span) => /处变更/.test(span.text()))
}

function staged(wrapper: VueWrapper): boolean {
  return changesSpan(wrapper) !== undefined
}

/** The plan rides a debounce; a real beat settles it (the MSW round
 *  trip rides the same wait). */
async function settlePlan(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 300))
  await flushPromises()
}

beforeEach(() => {
  captured.plans.length = 0
  captured.applies.length = 0
  server.listen({ onUnhandledRequest: 'bypass' })
})

afterEach(async () => {
  // Drain the strays (a debounced plan, a reload after apply) before
  // the server closes under them — an in-flight fetch at close reads
  // as an unhandled rejection.
  await new Promise((resolve) => setTimeout(resolve, 250))
  await flushPromises()
  server.resetHandlers()
  server.close()
  vi.restoreAllMocks()
})

describe('the fields facet write verbs', () => {
  it('apply starts disabled — nothing staged, nothing to commit', async () => {
    const wrapper = await mountPage()
    const apply = verbButton(wrapper, '提交')
    expect(apply).toBeDefined()
    expect(apply!.attributes('disabled')).toBeDefined()
  })

  it('the key cell stages primary membership; the staged count appears', async () => {
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, 5)
    await flushPromises()
    expect(staged(wrapper)).toBe(true)
  })

  it('the primary key order follows the toggling order (the plan payload carries it)', async () => {
    const wrapper = await mountPage()
    const machine = machineOf(wrapper)
    machine.clickCell(mouse(), 2, 5) // gen claimed first
    machine.clickCell(mouse(), 1, 5) // label claimed second
    await settlePlan()
    const last = captured.plans.at(-1)
    expect(last?.primary_columns).toEqual(['id', 'gen', 'label'])
  })

  it('the null cell of a primary member is a locked display — the toggle lands nothing', async () => {
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 0, 3)
    await flushPromises()
    expect(staged(wrapper)).toBe(false)
  })

  it('the null cell stages nullability off the key rows', async () => {
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, 3)
    await flushPromises()
    expect(staged(wrapper)).toBe(true)
  })

  it('the type cell publishes live while typing — the count appears before the commit', async () => {
    const wrapper = await mountPage()
    const machine = machineOf(wrapper)
    machine.clickCell(mouse(), 1, 1)
    machine.cellKeydown(key('F2'))
    machine.editInput(textInput('varchar(255)'))
    await flushPromises()
    expect(staged(wrapper)).toBe(true)
  })

  it('the add column verb stages a fresh row; the plan carries it', async () => {
    const wrapper = await mountPage()
    await verbButton(wrapper, '添加列')!.trigger('click')
    await settlePlan()
    expect(staged(wrapper)).toBe(true)
    const last = captured.plans.at(-1)
    expect((last?.columns as Array<{ name: string }> | undefined)?.at(-1)?.name).toBe('')
  })

  it('delete selected starts disabled — no selection to delete', async () => {
    const wrapper = await mountPage()
    const remove = verbButton(wrapper, '删除字段')
    expect(remove).toBeDefined()
    expect(remove!.attributes('disabled')).toBeDefined()
  })

  it('discard reverts the staged draft; the count disappears', async () => {
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, 5)
    await flushPromises()
    expect(staged(wrapper)).toBe(true)
    await verbButton(wrapper, '全部还原')!.trigger('click')
    await flushPromises()
    expect(staged(wrapper)).toBe(false)
  })

  it('undo pops the last staging gesture; the count disappears', async () => {
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, 5)
    await flushPromises()
    expect(staged(wrapper)).toBe(true)
    await verbButton(wrapper, '撤销')!.trigger('click')
    await flushPromises()
    expect(staged(wrapper)).toBe(false)
  })

  it('apply rides the plan: the commit request carries the draft', async () => {
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, 5)
    await settlePlan()
    await verbButton(wrapper, '提交')!.trigger('click')
    await flushPromises()
    expect(captured.applies.length).toBeGreaterThan(0)
  })

  it('during an apply the editing verbs lock and the stop verb takes the seat', async () => {
    server.use(
      http.post('*/rpc', async ({ request }) => {
        const body = (await request.json()) as { method: string }
        if (body.method === 'structure.apply') {
          await new Promise((resolve) => setTimeout(resolve, 200))
          return HttpResponse.json({ ok: true, data: { statuses: [], applied: 0 } })
        }
        if (body.method === 'metadata.columns') {
          return HttpResponse.json({ ok: true, data: liveColumns })
        }
        if (body.method === 'metadata.table_info') {
          return HttpResponse.json({
            ok: true,
            data: { properties: [], indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }] },
          })
        }
        return HttpResponse.json({ ok: true, data: {} })
      }),
    )
    const wrapper = await mountPage()
    machineOf(wrapper).clickCell(mouse(), 1, 5)
    await settlePlan()
    const commit = verbButton(wrapper, '提交')!.trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(verbButton(wrapper, '停止')).toBeDefined()
    expect(verbButton(wrapper, '添加列')!.attributes('disabled')).toBeDefined()
    await commit
    await flushPromises()
  })
})
