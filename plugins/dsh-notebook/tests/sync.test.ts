import { describe, expect, it } from 'vitest'
import { isNotebookChange, shouldApplyInitialView, shouldApplySavedVersion } from '../src/client/sync.ts'

describe('cross-page changes', () => {
  it('accepts a committed notebook change', () => {
    expect(isNotebookChange({
      type: 'notebook-changed',
      notebookId: 'nb-1',
      categories: ['notes', 'sources'],
      sourceId: 'page-1',
      at: 1,
    })).toBe(true)
  })

  it('rejects a late saved-version read', () => {
    expect(shouldApplySavedVersion(3, 2)).toBe(false)
    expect(shouldApplySavedVersion(3, 3)).toBe(true)
    expect(shouldApplySavedVersion(1, 2)).toBe(true)
  })

  it('accepts the first run after a newer background read failed', () => {
    expect(shouldApplyInitialView(1, 2, false)).toBe(true)
    expect(shouldApplyInitialView(1, 2, true)).toBe(false)
    expect(shouldApplyInitialView(2, 2, true)).toBe(true)
  })

  it('rejects incomplete or unknown changes', () => {
    expect(isNotebookChange({ type: 'notebook-changed', notebookId: 'nb-1', categories: [], sourceId: 'p', at: 1 })).toBe(false)
    expect(isNotebookChange({ type: 'notebook-changed', notebookId: 'nb-1', categories: ['chat'], sourceId: 'p', at: 1 })).toBe(false)
    expect(isNotebookChange(null)).toBe(false)
  })
})
