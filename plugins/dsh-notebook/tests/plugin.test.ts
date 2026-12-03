import { describe, expect, it } from 'vitest'
import { apply, name } from '../src/host/index.ts'
import { citationsFor } from '../src/host/service.ts'
import type { SourceInfo } from '../src/shared/types.ts'

describe('host plugin', () => {
  it('exposes the expected plugin identity and applies without Connection', () => {
    expect(name).toBe('notebook')
    const injected: string[][] = []
    expect(() => apply({
      inject: (names, callback) => {
        injected.push([...names])
        callback({ get: () => undefined })
        return undefined
      },
      effect: () => undefined,
      get: () => undefined,
    })).not.toThrow()
    expect(injected[0]).toEqual(['connection'])
  })
})

describe('answer citations', () => {
  const library: SourceInfo[] = [{
    id: 'a',
    path: '/tmp/a.pdf',
    name: 'a.pdf',
    addedAt: '2026-12-03T00:00:00.000Z',
    available: true,
    fingerprint: '1:1',
  }]
  const evidence = [
    { sourceId: 'a', sourceName: 'a.pdf', page: 1, text: 'first' },
    { sourceId: 'b', sourceName: 'b.pdf', page: 2, text: 'second' },
  ]

  it('honours explicit evidence markers', () => {
    const citations = citationsFor('see [2] only', evidence)
    expect(citations).toHaveLength(1)
    expect(citations[0]?.sourceId).toBe('b')
  })

  it('falls back to every supplied fragment when the answer has no markers', () => {
    const citations = citationsFor('plain answer', evidence)
    expect(citations).toHaveLength(2)
    expect(citations[0]?.fingerprint).toBeUndefined()
  })
})
