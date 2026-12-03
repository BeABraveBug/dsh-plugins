import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import type { BrowseEntry, BrowseResult } from '../shared/types.ts'
import { StoreError } from './errors.ts'
import { normalizeUserPath } from './user-path.ts'

const MAX_ENTRIES = 200

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** List one directory for the storage picker and the PDF add dialog. */
export async function browseDirectory(input: string | undefined): Promise<BrowseResult> {
  const path = normalizeUserPath(input === undefined || input.trim() === '' ? homedir() : input)
  let info
  try {
    info = await stat(path)
  } catch (error: unknown) {
    throw new StoreError('notebook/directory-unreadable', `无法访问目录：${messageOf(error)}`)
  }
  if (!info.isDirectory()) throw new StoreError('notebook/not-a-directory', '所选路径不是目录。')
  let dirents
  try {
    dirents = await readdir(path, { withFileTypes: true })
  } catch (error: unknown) {
    throw new StoreError('notebook/directory-unreadable', `无法读取目录：${messageOf(error)}`)
  }
  const entries: BrowseEntry[] = []
  let truncated = false
  for (const dirent of dirents.sort((left, right) => left.name.localeCompare(right.name))) {
    if (dirent.name.startsWith('.')) continue
    const child = join(path, dirent.name)
    if (dirent.isDirectory()) {
      entries.push({ name: dirent.name, path: child, kind: 'directory' })
    } else if (dirent.isFile() && extname(dirent.name).toLowerCase() === '.pdf') {
      let size: number | undefined
      try { size = (await stat(child)).size } catch { size = undefined }
      entries.push({ name: dirent.name, path: child, kind: 'file', ...(size === undefined ? {} : { size }) })
    }
    if (entries.length >= MAX_ENTRIES) {
      truncated = true
      break
    }
  }
  entries.sort((left, right) => left.kind === right.kind
    ? left.name.localeCompare(right.name)
    : left.kind === 'directory' ? -1 : 1)
  const parent = dirname(path)
  return { path, parent: parent === path ? null : parent, entries, truncated }
}
