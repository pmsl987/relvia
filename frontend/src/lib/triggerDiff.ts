/** Trigger-draft diff: the triggers section's editing-state view of
 *  what changed. The wire and the server compare the same shape.
 *  MySQL has no ALTER or RENAME TRIGGER — every change is a drop +
 *  create pair of standalone statements, so the local diff carries
 *  three words: add, drop, redefine (the distinction is the
 *  changed-cell marks only). The words compare by their trimmed,
 *  case-folded text (the server normalizes the spelling at render, so
 *  a re-spelled word must not stage a pair); the body compares by its
 *  trimmed text: the server trims at render, and a whitespace-only
 *  re-stage never renders a pair.
 */

import type { TriggerMeta } from '@/api/metadata'

export interface StructureDraftTrigger {
  id: number
  origin: string | null
  name: string
  timing: string
  event: string
  /** The body verbatim (the rendered CREATE carries it as staged). */
  body: string
  /** A staged delete (a brand-new row leaves outright). */
  deleted?: boolean
}

export type TriggerField = 'name' | 'timing' | 'event' | 'body'

export type TriggerChange =
  | { kind: 'add'; trigger: StructureDraftTrigger }
  | { kind: 'drop'; origin: string }
  | { kind: 'redefine'; origin: string; trigger: StructureDraftTrigger; fields: TriggerField[] }

export function diffTriggers(original: TriggerMeta[], draft: StructureDraftTrigger[]): TriggerChange[] {
  const currentByName = new Map(original.map((trigger) => [trigger.name, trigger]))
  const changes: TriggerChange[] = []
  const claimed = new Set<string>()

  for (const row of draft) {
    if (row.origin === null) {
      changes.push({ kind: 'add', trigger: row })
      continue
    }
    const current = currentByName.get(row.origin)
    if (!current) continue // a vanished origin is the plan channel's error to raise
    claimed.add(row.origin)
    const fields: TriggerField[] = []
    if (row.name.trim() !== row.origin) fields.push('name')
    if (row.timing.trim().toUpperCase() !== current.timing) fields.push('timing')
    if (row.event.trim().toUpperCase() !== current.event) fields.push('event')
    if (row.body.trim() !== current.body) fields.push('body')
    if (fields.length > 0) {
      changes.push({ kind: 'redefine', origin: row.origin, trigger: row, fields })
    }
  }
  for (const trigger of original) {
    if (!claimed.has(trigger.name)) {
      changes.push({ kind: 'drop', origin: trigger.name })
    }
  }
  return changes
}
