import { describe, expect, it } from 'vitest'
import { filterEntries } from './searchFilter'

interface Probe {
  title: string
  keywords?: string
}

describe('filterEntries', () => {
  it('ranks a title prefix over a title infix over a keyword-only hit, then cuts the cap', () => {
    const entries: Probe[] = [
      { title: 'x_user' }, // infix, corpus first
      { title: 'account', keywords: 'user' }, // keyword-only
      { title: 'user' }, // prefix, corpus last
    ]
    const { list, omitted } = filterEntries(entries, 'user', 2)
    expect(list.map((entry) => entry.title)).toEqual(['user', 'x_user'])
    expect(omitted).toBe(1)
  })

  it('matches segments spanning title and keywords in order', () => {
    const entries: Probe[] = [{ title: 'orders', keywords: 'prod main' }]
    const { list, omitted } = filterEntries(entries, 'orders prod', 200)
    expect(list).toHaveLength(1)
    expect(omitted).toBe(0)
  })

  it('passes an empty query through in corpus order under the cap', () => {
    const entries: Probe[] = [{ title: 'x_user' }, { title: 'user' }]
    const { list, omitted } = filterEntries(entries, '', 1)
    expect(list.map((entry) => entry.title)).toEqual(['x_user'])
    expect(omitted).toBe(1)
  })
})
