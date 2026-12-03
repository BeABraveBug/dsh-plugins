import { describe, expect, it } from 'vitest'
import { createRpcHandler, parseRange } from '../src/host/routes.ts'
import type { NotebookService } from '../src/host/service.ts'
import { StoreError } from '../src/host/errors.ts'

describe('range parsing', () => {
  it('accepts ordinary, open-ended and suffix ranges', () => {
    expect(parseRange(null, 100)).toBeNull()
    expect(parseRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 })
    expect(parseRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 })
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 })
  })

  it('rejects invalid and multi ranges', () => {
    expect(parseRange('bytes=0-2,4-5', 100)).toBe('invalid')
    expect(parseRange('bytes=100-', 100)).toBe('invalid')
    expect(parseRange('bytes=5-2', 100)).toBe('invalid')
    expect(parseRange('items=0-2', 100)).toBe('invalid')
  })
})

function handler(service: unknown): (request: Request) => Promise<Response> {
  return createRpcHandler(service as NotebookService)
}

function post(body: unknown): Request {
  return new Request('http://localhost/api/notebook/rpc', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

describe('RPC envelope', () => {
  it('returns a value envelope for a known operation', async () => {
    const response = await handler({ listSources: async () => [{ id: 's1' }] })(post({ op: 'library.list' }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, value: [{ id: 's1' }] })
  })

  it('rejects malformed JSON and unknown operations', async () => {
    const bad = await handler({})(post('{'))
    expect(bad.status).toBe(400)
    expect((await bad.json() as { ok: boolean }).ok).toBe(false)

    const unknown = await handler({})(post({ op: 'nope' }))
    expect((await unknown.json() as { ok: boolean }).ok).toBe(false)
  })

  it('validates fields before calling the service', async () => {
    const response = await handler({ createNotebook: async () => { throw new Error('must not run') } })(post({ op: 'notebooks.create' }))
    const envelope = await response.json() as { ok: boolean; error: { code: string } }
    expect(envelope.ok).toBe(false)
    expect(envelope.error.code).toBe('notebook/bad-request')
  })

  it('maps a domain failure without a 500', async () => {
    const response = await handler({
      listSources: async () => { throw new StoreError('notebook/storage-unavailable', '目录不可用') },
    })(post({ op: 'library.list' }))
    expect(response.status).toBe(200)
    const envelope = await response.json() as { ok: boolean; error: { code: string; message: string } }
    expect(envelope.ok).toBe(false)
    expect(envelope.error.code).toBe('notebook/storage-unavailable')
    expect(envelope.error.message).toBe('目录不可用')
  })
})
