import { describe, expect, it } from 'vitest'
import { deepLinkHref, notebookHref, readDeepLink } from '../src/client/deeplink.ts'

describe('Notebook query links', () => {
  it('reads a full notebook target', () => {
    expect(readDeepLink('?notebook=nb-1')).toEqual({ notebookId: 'nb-1' })
  })

  it('reads a Sources preview target', () => {
    expect(readDeepLink('?notebook=nb-1&view=sources&source=src-1&page=12')).toEqual({
      notebookId: 'nb-1',
      view: 'sources',
      sourceId: 'src-1',
      page: 12,
    })
  })

  it('reads a Workspace asset or app target', () => {
    expect(readDeepLink('?notebook=nb-1&view=workspace&note=note-1')).toEqual({
      notebookId: 'nb-1',
      view: 'workspace',
      noteId: 'note-1',
    })
    expect(readDeepLink('?notebook=nb-1&view=workspace&app=notes')).toEqual({
      notebookId: 'nb-1',
      view: 'workspace',
      app: 'notes',
    })
  })

  it('ignores unrelated and invalid links', () => {
    expect(readDeepLink('')).toBeNull()
    expect(readDeepLink('?view=sources')).toBeNull()
    expect(readDeepLink('?notebook=nb-1&view=unknown')).toEqual({ notebookId: 'nb-1' })
    expect(readDeepLink('?notebook=nb-1&view=sources&page=-2')).toEqual({
      notebookId: 'nb-1',
      view: 'sources',
    })
  })

  it('round-trips links without paths or credentials', () => {
    const link = deepLinkHref({
      notebookId: 'nb-1',
      view: 'sources',
      sourceId: 'src-1',
      page: 4,
      quote: 'old text',
      citationFingerprint: '10:100',
      fromNoteId: 'note-1',
    })
    expect(link).toBe('?notebook=nb-1&view=sources&source=src-1&page=4&quote=old+text&fp=10%3A100&fromNote=note-1')
    expect(readDeepLink(link)).toEqual({
      notebookId: 'nb-1',
      view: 'sources',
      sourceId: 'src-1',
      page: 4,
      quote: 'old text',
      citationFingerprint: '10:100',
      fromNoteId: 'note-1',
    })
    expect(notebookHref('nb-1')).toBe('?notebook=nb-1')
  })
})
