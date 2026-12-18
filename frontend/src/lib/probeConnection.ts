/**
 * The test-connection pill's shared machine: the immediate pending
 * word, the settled latency or failure text, and the pill's tone
 * classes. The manager list and the schema tree run the same per-row
 * sequence over it; the editor window probes the unsaved form through
 * the same outcome shaping.
 */

import { errorMessage } from '@/lib/errors'
import { i18n } from '@/lib/i18n'
import { testConnection, testConnectionForm, type ConnectionForm } from '@/api/connection'

export interface ProbePill {
  ok: boolean
  text: string
}

/** The pill's fresh state: the in-progress word (the row's immediate
 *  feedback, before the round trip). */
export function pendingProbe(): ProbePill {
  return { ok: true, text: i18n.global.t('connections.testing') }
}

/** One probe's settled state by connection id: the latency word, or
 *  the failure's message. */
export async function probeConnection(id: string): Promise<ProbePill> {
  try {
    const result = await testConnection(id)
    return probeOutcome(result)
  } catch (error) {
    return probeFailure(error)
  }
}

/** One probe's settled state for an unsaved form (the editor
 *  window's variant — the values currently on screen). */
export async function probeForm(form: ConnectionForm): Promise<ProbePill> {
  try {
    const result = await testConnectionForm(form)
    return probeOutcome(result)
  } catch (error) {
    return probeFailure(error)
  }
}

function probeOutcome(result: { latency_ms: number }): ProbePill {
  return { ok: true, text: i18n.global.t('connections.testOk', { ms: result.latency_ms }) }
}

function probeFailure(error: unknown): ProbePill {
  return { ok: false, text: errorMessage(error) }
}

/** The row pill's tone pair over the outcome. */
export function probePillTone(pill: ProbePill): string {
  return pill.ok ? 'bg-success/12 text-success-text' : 'bg-error/12 text-error-text'
}
