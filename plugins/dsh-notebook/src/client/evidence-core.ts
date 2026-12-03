import type { Citation, Evidence, EvidenceGap, SourceInfo } from '../shared/types.ts'

export interface PageText {
  readonly page: number
  readonly text: string
}

interface Chunk {
  readonly page: number
  readonly text: string
  readonly score: number
}

const CHUNK_CHARS = 900
const MIN_CHUNK = 80
const MAX_EVIDENCE_CHARS = 9000
const PER_SOURCE = 3

function termsOf(question: string): string[] {
  const lower = question.toLowerCase()
  const latin = lower.match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? []
  const cjk = lower.match(/[\u4e00-\u9fff]/g) ?? []
  const bigrams: string[] = []
  for (let index = 0; index + 1 < cjk.length; index += 1) {
    bigrams.push(`${cjk[index]}${cjk[index + 1]}`)
  }
  return [...new Set([...latin, ...bigrams])]
}

function chunksOfPage(page: PageText): { page: number; text: string }[] {
  const text = page.text
  if (text === '') return []
  if (text.length <= CHUNK_CHARS) return [{ page: page.page, text }]
  const chunks: { page: number; text: string }[] = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(start + CHUNK_CHARS, text.length)
    if (end < text.length) {
      const boundary = Math.max(
        text.lastIndexOf('。', end),
        text.lastIndexOf('！', end),
        text.lastIndexOf('？', end),
        text.lastIndexOf('；', end),
        text.lastIndexOf('. ', end),
      )
      if (boundary > start + MIN_CHUNK * 4) end = boundary + 1
    }
    const slice = text.slice(start, end).trim()
    if (slice.length >= MIN_CHUNK) chunks.push({ page: page.page, text: slice })
    if (end >= text.length) break
    start = Math.max(start + 1, end - 120)
  }
  return chunks
}

function scoreOf(text: string, terms: readonly string[]): number {
  let score = 0
  for (const term of terms) {
    if (term.length === 0) continue
    let offset = 0
    while (true) {
      const index = text.indexOf(term, offset)
      if (index < 0) break
      score += term.length >= 2 ? 2 : 1
      offset = index + term.length
    }
  }
  return score
}

export interface SelectedEvidence {
  readonly evidence: readonly Evidence[]
  readonly gaps: readonly EvidenceGap[]
}

/** Pick bounded, question-relevant page fragments from each selected source. */
export function selectEvidence(
  question: string,
  sources: readonly { readonly source: SourceInfo; readonly pages: readonly PageText[] }[],
): SelectedEvidence {
  const terms = termsOf(question)
  const evidence: Evidence[] = []
  const gaps: EvidenceGap[] = []
  let budget = MAX_EVIDENCE_CHARS
  const candidates: { sourceIndex: number; chunk: Chunk }[] = []
  const first: { sourceIndex: number; chunk: Chunk }[] = []
  sources.forEach((entry, sourceIndex) => {
    const chunks: Chunk[] = []
    for (const page of entry.pages) {
      for (const chunk of chunksOfPage(page)) {
        chunks.push({ page: chunk.page, text: chunk.text, score: scoreOf(chunk.text, terms) })
      }
    }
    if (chunks.length === 0) {
      gaps.push({
        sourceId: entry.source.id,
        sourceName: entry.source.name,
        reason: '没有提取到可用文字，可能为扫描版。',
      })
      return
    }
    chunks.sort((left, right) => right.score - left.score || left.page - right.page)
    const top = chunks[0] as Chunk
    first.push({ sourceIndex, chunk: top })
    for (const chunk of chunks.slice(1, PER_SOURCE)) candidates.push({ sourceIndex, chunk })
  })
  const seen = new Set<string>()
  const accept = (sourceIndex: number, chunk: Chunk): void => {
    const key = `${sourceIndex}:${chunk.page}:${chunk.text.slice(0, 64)}`
    if (seen.has(key)) return
    if (chunk.text.length > budget) return
    seen.add(key)
    budget -= chunk.text.length
    const source = sources[sourceIndex]?.source
    evidence.push({
      sourceId: source?.id ?? '',
      sourceName: source?.name ?? '',
      page: chunk.page,
      text: chunk.text,
      ...(source?.fingerprint === undefined ? {} : { fingerprint: source.fingerprint }),
    })
  }
  for (const item of first) accept(item.sourceIndex, item.chunk)
  candidates.sort((left, right) => right.chunk.score - left.chunk.score)
  for (const item of candidates) accept(item.sourceIndex, item.chunk)
  const order = new Map(sources.map((entry, index) => [entry.source.id, index]))
  evidence.sort((left, right) => {
    const leftIndex = order.get(left.sourceId) ?? 0
    const rightIndex = order.get(right.sourceId) ?? 0
    return leftIndex - rightIndex || left.page - right.page
  })
  return { evidence, gaps }
}

/** Attach the current file fingerprint so a replaced PDF can be flagged later. */
export function citationsOf(evidence: readonly Evidence[]): Citation[] {
  const seen = new Set<string>()
  const result: Citation[] = []
  for (const item of evidence) {
    const key = `${item.sourceId}\u0000${item.page}\u0000${item.text.slice(0, 80)}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push({
      sourceId: item.sourceId,
      sourceName: item.sourceName,
      page: item.page,
      text: item.text,
      ...(item.fingerprint === undefined ? {} : { fingerprint: item.fingerprint }),
    })
  }
  return result
}
