import { homedir } from 'node:os'
import { join } from 'node:path'

/** DSH runtime data directory; `DSH_HOME` wins when the host sets it. */
export function dshHome(): string {
  const configured = process.env.DSH_HOME?.trim()
  if (configured !== undefined && configured !== '') return configured
  return join(homedir(), '.dsh')
}

/** Default notebook storage directory shown on first open. */
export function defaultStorageRoot(home: string = dshHome()): string {
  return join(home, 'Documents', 'dsh-notebook')
}

/** Plugin-owned settings file; it records the storage directory the user confirmed. */
export function settingsFile(home: string = dshHome()): string {
  return join(home, 'dsh-notebook', 'settings.json')
}

export function libraryFile(root: string): string {
  return join(root, 'library.json')
}

export function notebooksRoot(root: string): string {
  return join(root, 'notebooks')
}

export function notebookDir(root: string, id: string): string {
  return join(notebooksRoot(root), id)
}

export function notebookFile(root: string, id: string): string {
  return join(notebookDir(root, id), 'notebook.json')
}

const NOTEBOOK_ID = /^[A-Za-z0-9_-]{8,80}$/

export function isValidNotebookId(value: string): boolean {
  return NOTEBOOK_ID.test(value)
}
