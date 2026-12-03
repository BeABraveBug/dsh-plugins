import type { Evidence, EvidenceGap } from './types.ts'

/** Format one turn's evidence, gaps and question for a model prompt. */
export function turnText(
  question: string,
  evidence: readonly Evidence[],
  gaps: readonly EvidenceGap[],
): string {
  const sections: string[] = []
  if (evidence.length > 0) {
    sections.push(evidence
      .map((item, index) => `【资料 ${index + 1}】《${item.sourceName}》第 ${item.page} 页\n${item.text}`)
      .join('\n\n'))
  }
  if (gaps.length > 0) {
    sections.push(`【证据缺口】\n${gaps.map(gap => `《${gap.sourceName}》：${gap.reason}`).join('\n')}`)
  }
  sections.push(`【问题】\n${question}`)
  return sections.join('\n\n')
}
