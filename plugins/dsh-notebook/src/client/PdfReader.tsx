import type { ReactElement } from 'react'
import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Citation, SourceInfo } from './api.ts'
import type { Translate } from './i18n.ts'
import { ChevronLeftIcon, ChevronRightIcon } from './icons.tsx'
import { loadDocument, pdfjsLib } from './pdf.ts'

interface PdfReaderProps {
  readonly t: Translate
  readonly source: SourceInfo
  readonly page: number
  readonly snippet?: Citation
  readonly onPageChange: (page: number) => void
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Single-page PDF preview with a selectable text layer and page jumping. */
export function PdfReader({ t, source, page, snippet, onPageChange }: PdfReaderProps): ReactElement | null {
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null)
  const [numPages, setNumPages] = useState(0)
  const [zoom, setZoom] = useState(1)
  const [width, setWidth] = useState(320)
  const [loading, setLoading] = useState(true)
  const [rendering, setRendering] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  const [pageInput, setPageInput] = useState(String(page))
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const textLayerRef = useRef<HTMLDivElement | null>(null)
  const renderTaskRef = useRef<{ cancel(): void } | null>(null)
  const textTaskRef = useRef<{ cancel(): void } | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setDocument(null)
    setNumPages(0)
    loadDocument(source).then(next => {
      if (cancelled) return
      setDocument(next)
      setNumPages(next.numPages)
      setLoading(false)
      if (page > next.numPages) {
        setMissing(true)
        onPageChange(next.numPages)
      } else {
        setMissing(false)
      }
    }).catch((cause: unknown) => {
      if (cancelled) return
      setError(messageOf(cause))
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [source.id, source.fingerprint])

  useEffect(() => { setPageInput(String(page)) }, [page])

  useEffect(() => {
    const scroller = scrollRef.current
    if (scroller === null) return
    const observer = new ResizeObserver(entries => {
      const next = entries[0]?.contentRect.width
      if (next !== undefined && next > 0) setWidth(next)
    })
    observer.observe(scroller)
    setWidth(scroller.clientWidth)
    return () => observer.disconnect()
  }, [loading])

  useEffect(() => {
    const current = document
    if (current === null) return
    let cancelled = false
    setRendering(true)
    renderTaskRef.current?.cancel()
    ;(async () => {
      try {
        const target = Math.min(Math.max(1, page), current.numPages)
        const pdfPage = await current.getPage(target)
        if (cancelled) return
        const base = pdfPage.getViewport({ scale: 1 })
        const fit = Math.max(0.1, (width - 24) / base.width)
        const viewport = pdfPage.getViewport({ scale: fit * zoom })
        const canvas = canvasRef.current
        if (canvas === null) return
        const ratio = window.devicePixelRatio || 1
        canvas.width = Math.max(1, Math.floor(viewport.width * ratio))
        canvas.height = Math.max(1, Math.floor(viewport.height * ratio))
        canvas.style.width = `${viewport.width}px`
        canvas.style.height = `${viewport.height}px`
        const task = pdfPage.render({
          canvas,
          viewport,
          transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
        })
        renderTaskRef.current = task
        await task.promise
        if (cancelled) return
        setRendering(false)
        const textContent = await pdfPage.getTextContent()
        if (cancelled) return
        const layer = textLayerRef.current
        if (layer !== null) {
          textTaskRef.current?.cancel?.()
          textTaskRef.current = null
          layer.replaceChildren()
          layer.style.setProperty('--scale-factor', String(viewport.scale))
          layer.style.setProperty('--total-scale-factor', String(viewport.scale))
          const textLayer = new pdfjsLib.TextLayer({ textContentSource: textContent, container: layer, viewport })
          textTaskRef.current = textLayer
          await textLayer.render()
          if (!cancelled) textTaskRef.current = null
        }
      } catch (cause: unknown) {
        if (cancelled) return
        if ((cause as { name?: string } | null)?.name === 'RenderingCancelledException') return
        setError(messageOf(cause))
        setRendering(false)
      }
    })()
    return () => {
      cancelled = true
      renderTaskRef.current?.cancel()
      textTaskRef.current?.cancel?.()
    }
  }, [document, page, zoom, width])

  const go = (target: number): void => {
    if (numPages === 0) return
    onPageChange(Math.min(Math.max(1, target), numPages))
  }

  return (
    <div className="dshnb-pdf">
      {snippet !== undefined && (
        <div className="dshnb-snippet" role="note">
          <span className="dshnb-muted">{snippet.sourceName} · {t('notebook.citationPage').replace('{page}', String(snippet.page))}</span>
          <p>{snippet.text}</p>
          {snippet.fingerprint === undefined && <p className="dshnb-warn-text">{t('notebook.citationVersionCheck')}</p>}
          {snippet.fingerprint !== undefined && source.fingerprint !== undefined && snippet.fingerprint !== source.fingerprint && (
            <p className="dshnb-warn-text">{t('notebook.citationMoved')}</p>
          )}
          {missing && <p className="dshnb-warn-text">{t('notebook.citationNotLocated')}</p>}
        </div>
      )}
      <div className="dshnb-pdf-toolbar">
        <button type="button" className="dshnb-icon-button" aria-label="上一页" disabled={page <= 1} onClick={() => go(page - 1)}>
          <ChevronLeftIcon />
        </button>
        <form
          className="dshnb-page-form"
          onSubmit={event => {
            event.preventDefault()
            const value = Number(pageInput)
            if (Number.isFinite(value)) go(Math.floor(value))
            else setPageInput(String(page))
          }}
        >
          <input
            type="text"
            inputMode="numeric"
            aria-label={t('notebook.page')}
            value={pageInput}
            onChange={event => setPageInput(event.target.value)}
            onBlur={() => setPageInput(String(page))}
          />
          <span className="dshnb-muted">/ {numPages === 0 ? '—' : numPages}</span>
        </form>
        <button type="button" className="dshnb-icon-button" aria-label="下一页" disabled={page >= numPages} onClick={() => go(page + 1)}>
          <ChevronRightIcon />
        </button>
        <span className="dshnb-spacer" />
        <button type="button" className="dshnb-text-button" aria-label="缩小" onClick={() => setZoom(value => Math.max(0.5, Math.round((value - 0.1) * 10) / 10))}>−</button>
        <span className="dshnb-muted">{Math.round(zoom * 100)}%</span>
        <button type="button" className="dshnb-text-button" aria-label="放大" onClick={() => setZoom(value => Math.min(3, Math.round((value + 0.1) * 10) / 10))}>＋</button>
      </div>
      {error !== null ? (
        <div className="dshnb-empty dshnb-pdf-error">
          <p>{t('notebook.pdfFailed')}</p>
          <p className="dshnb-muted">{error}</p>
          <p className="dshnb-muted">{t('notebook.citationNotLocated')}</p>
        </div>
      ) : loading ? (
        <div className="dshnb-empty"><p>{t('notebook.loadingPdf')}</p></div>
      ) : (
        <div className="dshnb-pdf-scroll" ref={scrollRef}>
          <div className="dshnb-pdf-canvas-wrap">
            <canvas ref={canvasRef} className="dshnb-pdf-canvas" />
            <div ref={textLayerRef} className="dshnb-text-layer" />
          </div>
          {rendering && <p className="dshnb-pdf-progress dshnb-muted">…</p>}
        </div>
      )}
    </div>
  )
}
