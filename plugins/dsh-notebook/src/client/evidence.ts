import type { Evidence, EvidenceGap, SourceInfo } from '../shared/types.ts'
import { loadDocument } from './pdf.ts'
import type { PageText } from './evidence-core.ts'

export type { PageText } from './evidence-core.ts'
export { selectEvidence, citationsOf } from './evidence-core.ts'
export type { SelectedEvidence } from './evidence-core.ts'

export type ExtractionStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'error'

export interface ExtractionState {
  readonly status: ExtractionStatus
  readonly fingerprint?: string
  readonly pages?: readonly PageText[]
  readonly progress?: number
  readonly total?: number
  readonly error?: string
}

const textCache = new Map<string, Promise<PageText[]>>()

function cacheKey(source: SourceInfo): string {
  return `${source.id}:${source.fingerprint ?? ''}`
}

/** Extract one page-normalized text layer in the browser; content never leaves the machine. */
export function extractPages(
  source: SourceInfo,
  onProgress?: (done: number, total: number) => void,
): Promise<PageText[]> {
  const key = cacheKey(source)
  const cached = textCache.get(key)
  if (cached !== undefined) return cached
  const promise = (async (): Promise<PageText[]> => {
    const document = await loadDocument(source)
    const pages: PageText[] = []
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber)
      const content = await page.getTextContent()
      const text = content.items
        .map(item => ('str' in item && typeof item.str === 'string' ? `${item.str}${item.hasEOL ? '\n' : ''}` : ''))
        .join('')
        .replace(/\s+/g, ' ')
        .trim()
      pages.push({ page: pageNumber, text })
      onProgress?.(pageNumber, document.numPages)
    }
    return pages
  })()
  textCache.set(key, promise)
  promise.catch(() => textCache.delete(key))
  return promise
}
