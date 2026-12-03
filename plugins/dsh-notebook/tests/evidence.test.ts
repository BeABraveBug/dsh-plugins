import { describe, expect, it } from 'vitest'
import { citationsOf, selectEvidence } from '../src/client/evidence-core.ts'
import type { SourceInfo } from '../src/shared/types.ts'

function source(id: string, fingerprint = '10:100'): SourceInfo {
  return {
    id,
    path: `/tmp/${id}.pdf`,
    name: `${id}.pdf`,
    addedAt: '2026-12-03T00:00:00.000Z',
    available: true,
    size: 10,
    modifiedAt: 100,
    fingerprint,
  }
}

describe('evidence selection', () => {
  it('picks relevant pages from every source and reports an empty source as a gap', () => {
    const result = selectEvidence('检索质量如何评估？', [
      {
        source: source('a'),
        pages: [
          { page: 1, text: '本章介绍背景。' },
          { page: 2, text: '检索质量通过召回率和精确率评估，检索质量还需要人工核对。' },
        ],
      },
      { source: source('b'), pages: [{ page: 1, text: '' }] },
    ])
    expect(result.evidence.length).toBeGreaterThan(0)
    expect(result.evidence.some(item => item.page === 2)).toBe(true)
    expect(result.evidence.every(item => item.fingerprint === '10:100')).toBe(true)
    expect(result.gaps[0]?.sourceId).toBe('b')
    expect(result.gaps[0]?.reason).toContain('扫描')
  })

  it('keeps at least one fragment per source for cross-source comparison', () => {
    const result = selectEvidence('compare', [
      { source: source('a'), pages: [{ page: 1, text: 'alpha evidence text' }] },
      { source: source('b'), pages: [{ page: 3, text: 'beta evidence text' }] },
    ])
    expect(result.evidence.map(item => item.sourceId).sort()).toEqual(['a', 'b'])
    expect(result.gaps).toHaveLength(0)
  })

  it('uses the evidence fingerprint and only falls back to the current file', () => {
    const stored = citationsOf(
      [{ sourceId: 'a', sourceName: 'a.pdf', page: 2, text: 'quote', fingerprint: '5:500' }],
    )
    expect(stored[0]?.fingerprint).toBe('5:500')
    const legacy = citationsOf(
      [{ sourceId: 'a', sourceName: 'a.pdf', page: 2, text: 'quote' }],
    )
    expect(legacy[0]?.fingerprint).toBeUndefined()
  })
})
