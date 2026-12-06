/**
 * The reason-code registry's locale gate. The Go domain package owns
 * the codes and the driver's scan test locks its call sites; this spec
 * locks the third register — every registered code must carry an
 * entry under errors.structure.<scope> in both languages, in the
 * scope the wire promises (structure.plan_conflict reads conflict,
 * structure.plan_failed reads failure). Presence alone is not enough:
 * an entry nested one level off reads as a raw code in the UI, which
 * is exactly the failure this gate exists to catch.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import en from './en'
import zh from './zh'

type Scope = 'conflict' | 'failure'

/** Parse the Go registry: the constants above the plan_failed group
 *  comment are conflict scope, the ones below it are failure scope. A
 *  missing marker or a thin harvest means the scan rotted — fail loud
 *  instead of passing vacuously. */
function registry(): Map<string, Scope> {
  const path = fileURLToPath(
    new URL('../../../internal/domain/structure_reason.go', import.meta.url),
  )
  const source = readFileSync(path, 'utf8')
  const marker = source.indexOf('// Plan failures')
  if (marker < 0) throw new Error('plan-failures group not found: the registry scan is broken')
  const codes = new Map<string, Scope>()
  for (const match of source.matchAll(/^\s*StructureReason\w+\s*=\s*"([a-z0-9_]+)"/gm)) {
    codes.set(match[1], (match.index ?? 0) < marker ? 'conflict' : 'failure')
  }
  if (codes.size < 40) throw new Error(`registry scan found ${codes.size} codes: the scan is broken`)
  return codes
}

function entry(messages: typeof zh, scope: Scope, code: string): unknown {
  const structure = messages.errors.structure as unknown as Record<string, Record<string, unknown>>
  return structure[scope]?.[code]
}

describe('reason-code locale entries', () => {
  const codes = registry()

  it('carries a non-empty entry in both languages at the promised scope', () => {
    const misses: string[] = []
    for (const [code, scope] of codes) {
      for (const [language, messages] of [
        ['zh', zh],
        ['en', en],
      ] as const) {
        const text = entry(messages, scope, code)
        if (typeof text !== 'string' || text === '') misses.push(`${language} ${scope}.${code}`)
      }
    }
    expect(misses).toEqual([])
  })
})
