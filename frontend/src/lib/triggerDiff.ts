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
import { nameKeyedDiff } from './diffWalk'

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
  return nameKeyedDiff<TriggerChange, TriggerMeta, StructureDraftTrigger, TriggerField>({
    original,
    draft,
    addOf: (trigger) => ({ kind: 'add', trigger }),
    fieldsOf: (current, row): TriggerField[] => {
      const fields: TriggerField[] = []
      if (row.name.trim() !== row.origin) fields.push('name')
      if (row.timing.trim().toUpperCase() !== current.timing) fields.push('timing')
      if (row.event.trim().toUpperCase() !== current.event) fields.push('event')
      if (row.body.trim() !== current.body) fields.push('body')
      return fields
    },
    changeOf: (origin, trigger, _current, fields) =>
      fields.length > 0 ? { kind: 'redefine', origin, trigger, fields } : null,
    dropOf: (origin) => ({ kind: 'drop', origin }),
  })
}
