import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import { undoKeydown, type EditSessionContract } from './verbBar'

// Headless: the handler's guard chain is the contract — plain event
// objects drive it, state not DOM.
class FakeElement {
  closest: (selector: string) => unknown
  constructor(editable: boolean) {
    this.closest = () => (editable ? 'element' : null)
  }
}

function session(overrides?: Partial<EditSessionContract>): EditSessionContract {
  return {
    pending: computed(() => 1),
    applying: ref(false),
    canApply: computed(() => true),
    canDiscard: computed(() => true),
    canUndo: computed(() => true),
    canRedo: computed(() => true),
    apply: () => Promise.resolve(),
    discard: () => {},
    stop: () => {},
    undo: vi.fn(),
    redo: vi.fn(),
    ...overrides,
  }
}

function event(overrides?: Record<string, unknown>): KeyboardEvent {
  return {
    ctrlKey: true,
    metaKey: false,
    shiftKey: false,
    key: 'z',
    target: null,
    preventDefault: vi.fn(),
    ...overrides,
  } as unknown as KeyboardEvent
}

describe('undoKeydown', () => {
  beforeEach(() => {
    vi.stubGlobal('HTMLElement', FakeElement)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('Ctrl+Z drives the contract undo and consumes the keystroke', () => {
    const contract = session()
    const press = event()
    undoKeydown(() => contract, () => true)(press)
    expect(contract.undo).toHaveBeenCalledOnce()
    expect(press.preventDefault).toHaveBeenCalledOnce()
  })

  it('Ctrl+Y drives the contract redo', () => {
    const contract = session()
    undoKeydown(() => contract, () => true)(event({ key: 'y' }))
    expect(contract.redo).toHaveBeenCalledOnce()
  })

  it('a plain keystroke or a Shift modifier never reaches the stack', () => {
    const contract = session()
    const handler = undoKeydown(() => contract, () => true)
    handler(event({ ctrlKey: false }))
    handler(event({ shiftKey: true }))
    expect(contract.undo).not.toHaveBeenCalled()
    expect(contract.redo).not.toHaveBeenCalled()
  })

  it('a disabled surface keeps the stack closed', () => {
    const contract = session()
    undoKeydown(() => contract, () => false)(event())
    expect(contract.undo).not.toHaveBeenCalled()
  })

  it('an editable target keeps the input native undo', () => {
    const contract = session()
    undoKeydown(() => contract, () => true)(
      event({ target: new FakeElement(true) }),
    )
    expect(contract.undo).not.toHaveBeenCalled()
  })

  it('a grid target (non-editable element) reaches the stack', () => {
    const contract = session()
    undoKeydown(() => contract, () => true)(
      event({ target: new FakeElement(false) }),
    )
    expect(contract.undo).toHaveBeenCalledOnce()
  })

  it('an absent session answers nothing', () => {
    const contract = session()
    undoKeydown(() => null, () => true)(event())
    expect(contract.undo).not.toHaveBeenCalled()
  })

  it('a closed stack returns before consuming the keystroke', () => {
    const preventDefault = vi.fn()
    const contract = session({ canUndo: computed(() => false) })
    undoKeydown(() => contract, () => true)(event({ preventDefault }))
    expect(contract.undo).not.toHaveBeenCalled()
    expect(preventDefault).not.toHaveBeenCalled()
  })
})
