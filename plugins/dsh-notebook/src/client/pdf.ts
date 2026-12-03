import * as pdfjsLib from 'pdfjs-dist'
import workerSource from 'pdfjs-dist/build/pdf.worker.min.mjs?raw'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { fileUrl, pdfjsAssetUrl } from './api.ts'
import type { SourceInfo } from './api.ts'

let workerPort: Worker | null = null

/** Create the single shared PDF.js worker used by previews and text extraction. */
export function ensurePdfWorker(): void {
  if (workerPort !== null) return
  const blob = new Blob([workerSource], { type: 'text/javascript' })
  const url = URL.createObjectURL(blob)
  workerPort = new Worker(url, { type: 'module' })
  pdfjsLib.GlobalWorkerOptions.workerPort = workerPort
}

interface CachedDocument {
  readonly fingerprint: string
  readonly promise: Promise<PDFDocumentProxy>
}

const documents = new Map<string, CachedDocument>()

/** Load one source through the authenticated Host file route, reusing the cached document. */
export function loadDocument(source: SourceInfo): Promise<PDFDocumentProxy> {
  ensurePdfWorker()
  const fingerprint = source.fingerprint ?? ''
  const cached = documents.get(source.id)
  if (cached !== undefined && cached.fingerprint === fingerprint) return cached.promise
  const promise = pdfjsLib.getDocument({
    url: fileUrl(source.id),
    cMapUrl: pdfjsAssetUrl('cmap'),
    cMapPacked: true,
    standardFontDataUrl: pdfjsAssetUrl('font'),
  }).promise
  documents.set(source.id, { fingerprint, promise })
  promise.catch(() => {
    if (documents.get(source.id)?.promise === promise) documents.delete(source.id)
  })
  return promise
}

export function forgetDocument(sourceId: string): void {
  documents.delete(sourceId)
}

export { pdfjsLib }
export type { PDFDocumentProxy }
