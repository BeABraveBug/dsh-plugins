import { homedir } from 'node:os'
import { join, normalize, resolve } from 'node:path'
import { StoreError } from './errors.ts'

/** Expand a leading `~` and resolve one user-supplied absolute path. */
export function normalizeUserPath(input: string): string {
  const trimmed = input.trim()
  const expanded = trimmed === '~'
    ? homedir()
    : trimmed.startsWith('~/') ? join(homedir(), trimmed.slice(2)) : trimmed
  if (expanded === '') throw new StoreError('notebook/bad-request', '路径不能为空。')
  return normalize(resolve(expanded))
}
