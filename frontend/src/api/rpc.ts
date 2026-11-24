/**
 * Unified RPC client: picks the transport at runtime.
 *
 * - Desktop shell: Wails IPC bindings (window._wails bridge)
 * - Browser: POST /rpc JSON envelope
 *
 * Both channels surface the same error contract {code, params, detail}.
 */

export class RpcError extends Error {
  constructor(
    public code: string,
    public params?: Record<string, unknown>,
    public detail?: string,
  ) {
    super(code)
    this.name = 'RpcError'
  }
}

interface ErrorShape {
  code?: string
  params?: Record<string, unknown>
  detail?: string
}

interface HttpEnvelope<T> {
  ok: boolean
  data?: T
  error?: ErrorShape
}

/** The single IPC binding: the Go-side bridge forwards {method, params}
 *  through the same dispatcher the HTTP endpoint uses. */
const IPC_BRIDGE_METHOD = 'github.com/ykan821/kingfisher/internal/transport/wails.Bridge.Call'

/** Default call timeout: a dead backend must not hang the UI forever. */
const DEFAULT_TIMEOUT_MS = 30_000

export interface RpcOptions {
  /** Wall-clock cap for the call; null = none. A cancellable long run
   *  (structure.apply) passes null: the server ignores disconnects, so
   *  a client timer would only orphan the still-running result. */
  timeoutMs?: number | null
}

function hasWails(): boolean {
  return typeof window !== 'undefined' && (window as { _wails?: unknown })._wails !== undefined
}

/** True in the desktop shell (Wails IPC available). */
export function isDesktop(): boolean {
  return hasWails()
}

/** Bridge bindings outside the dispatcher (window-close handshake).
 *  Names mirror the Go-side wails.Bridge methods. */
const IPC_BRIDGE_PACKAGE = 'github.com/ykan821/kingfisher/internal/transport/wails.Bridge.'

/** Subscribe to the desktop shell's close-request event; returns an
 *  unsubscribe. Browser mode: a no-op subscription. */
export function desktopOnCloseRequested(callback: () => void): () => void {
  if (!hasWails()) return () => {}
  let unsubscribe: (() => void) | undefined
  let disposed = false
  void import('@wailsio/runtime').then(({ Events }) => {
    if (disposed) return
    unsubscribe = Events.On('app:close-requested', callback)
  })
  return () => {
    disposed = true
    unsubscribe?.()
  }
}

/** Answer the close request with "confirmed" (the window then closes). */
export async function desktopAllowClose(): Promise<void> {
  const { Call } = await import('@wailsio/runtime')
  await Call.ByName(`${IPC_BRIDGE_PACKAGE}AllowClose`)
}

export async function rpc<T>(method: string, params?: unknown, options?: RpcOptions): Promise<T> {
  const timeoutMs = options?.timeoutMs === null ? null : (options?.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  if (hasWails()) return callIpc<T>(method, timeoutMs, params)
  return callHttp<T>(method, timeoutMs, params)
}

async function callIpc<T>(method: string, timeoutMs: number | null, params?: unknown): Promise<T> {
  const { Call } = await import('@wailsio/runtime')
  const call = Call.ByName(IPC_BRIDGE_METHOD, { method, params: params ?? {} })
  let timedOut = false
  const timer =
    timeoutMs === null
      ? undefined
      : setTimeout(() => {
          timedOut = true
          call.cancel()
        }, timeoutMs)
  try {
    return (await call) as T
  } catch (e) {
    // A rejection following our own cancel is the timeout — map it to
    // the same code the HTTP path uses, not a cause-less unknown.
    if (timedOut) throw new RpcError('rpc.timeout')
    throw toRpcError(e)
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function callHttp<T>(method: string, timeoutMs: number | null, params?: unknown): Promise<T> {
  let body: HttpEnvelope<T>
  try {
    const controller = new AbortController()
    const timer =
      timeoutMs === null ? undefined : setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch('/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method, params: params ?? {} }),
        signal: timeoutMs === null ? undefined : controller.signal,
      })
      body = (await res.json()) as HttpEnvelope<T>
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new RpcError('rpc.timeout')
    }
    // Non-JSON answers (e.g. an HTML fallback page) mean the endpoint
    // is not there — reachable, but not an rpc server.
    throw new RpcError('rpc.unreachable')
  }
  if (!body.ok)
    throw new RpcError(
      body.error?.code ?? 'rpc.unknown_error',
      body.error?.params,
      body.error?.detail,
    )
  return body.data as T
}

/** Normalize any thrown value into an RpcError, unwrapping the Wails `cause`. */
function toRpcError(e: unknown): RpcError {
  const cause = (e as { cause?: unknown }).cause
  for (const candidate of [cause, e]) {
    const shape = parseShape(candidate)
    if (shape?.code) return new RpcError(shape.code, shape.params, shape.detail)
  }
  return new RpcError('rpc.unknown_error', undefined, e instanceof Error ? e.message : String(e))
}

function parseShape(v: unknown): ErrorShape | undefined {
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as ErrorShape
    } catch {
      return undefined
    }
  }
  if (v && typeof v === 'object' && 'code' in v) return v as ErrorShape
  return undefined
}
