// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent } from 'vue'
import { useRiskGuard } from './riskGuard'
import { useWorkspaceStore } from '@/stores/workspace'

// The guard merges every contribution on a tab into one status write —
// a contributor going idle must never clobber another one's risk — and
// window-level contributions count into the app-exit handshake through
// the store overlay.

const tabHarness = defineComponent({
  props: {
    tabId: { type: String, required: true },
    busy: { type: Boolean, default: false },
    pending: { type: Number, default: 0 },
  },
  setup(props) {
    useRiskGuard(props.tabId, () => props.busy, () => props.pending)
    return () => null
  },
})

const overlayHarness = defineComponent({
  props: { busy: { type: Boolean, default: false } },
  setup(props) {
    useRiskGuard(undefined, () => props.busy, () => 0)
    return () => null
  },
})

describe('useRiskGuard', () => {
  beforeEach(() => {
    // The workspace store reads persisted state at construction; the
    // happy-dom storage shim is not functional, so stand in a minimal one.
    Object.defineProperty(window, 'localStorage', {
      value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      configurable: true,
    })
    setActivePinia(createPinia())
  })

  it('merges two contributions on one tab and survives one going idle', async () => {
    const store = useWorkspaceStore()
    const idle = mount(tabHarness, { props: { tabId: 't1' } })
    const busy = mount(tabHarness, { props: { tabId: 't1', busy: true, pending: 2 } })
    expect(store.tabStatus.t1).toEqual({ busy: true, pending: 2 })

    await busy.setProps({ busy: false, pending: 1 })
    expect(store.tabStatus.t1).toEqual({ busy: false, pending: 1 })

    busy.unmount()
    expect(store.tabStatus.t1).toEqual({ busy: false, pending: 0 })
    idle.unmount()
    expect(store.tabStatus.t1).toBeUndefined()
  })

  it('counts the window-level overlay into the exit handshake', async () => {
    const store = useWorkspaceStore()
    expect(store.anyTabAtRisk).toBe(false)

    const overlay = mount(overlayHarness, { props: { busy: true } })
    expect(store.overlayRisk).toBe(1)
    expect(store.anyTabAtRisk).toBe(true)

    await overlay.setProps({ busy: false })
    expect(store.anyTabAtRisk).toBe(false)

    overlay.unmount()
    expect(store.overlayRisk).toBe(0)
  })

  it('two window-level contributions keep the overlay exact across unmounts', async () => {
    const store = useWorkspaceStore()
    const first = mount(overlayHarness, { props: { busy: true } })
    const second = mount(overlayHarness, { props: { busy: true } })
    expect(store.overlayRisk).toBe(2)

    first.unmount()
    expect(store.overlayRisk).toBe(1)
    second.unmount()
    expect(store.overlayRisk).toBe(0)
  })
})
