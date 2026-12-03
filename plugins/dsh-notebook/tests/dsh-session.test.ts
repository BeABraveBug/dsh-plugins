import { describe, expect, it } from 'vitest'
import { projectEvents, projectTurnOutcomes, type SessionEventEntryLike } from '../src/client/dsh-session.ts'
import type { DshTurn, SourceInfo } from '../src/shared/types.ts'

function source(id: string, fingerprint = '10:100'): SourceInfo {
  return {
    id,
    path: `/tmp/${id}.pdf`,
    name: `${id}.pdf`,
    addedAt: '2026-12-03T00:00:00.000Z',
    available: true,
    size: 10,
    modifiedAt: 100,
    fingerprint,
  }
}

const turn: DshTurn = {
  requestId: 'req-1',
  question: '本轮问题',
  evidence: [{ sourceId: 'a', sourceName: 'a.pdf', page: 2, text: '证据原文' }],
  gaps: [{ sourceId: 'b', sourceName: 'b.pdf', reason: '扫描版' }],
  status: 'done',
  createdAt: '2026-12-03T00:00:00.000Z',
}

function entries(): SessionEventEntryLike[] {
  return [
    {
      type: 'event',
      event: {
        type: 'user/message',
        seq: 1,
        data: {
          id: 'u1',
          source: { kind: 'user', rpcId: 'req-1' },
          content: [{ type: 'text', text: '本轮问题\n\n【资料 1】...' }],
        },
      },
    },
    {
      type: 'event',
      event: {
        type: 'assistant/message',
        seq: 2,
        data: {
          turn: 1,
          step: 1,
          message: { id: 'a1', content: [{ type: 'text', text: '回答正文' }, { type: 'reasoning', text: '思考' }] },
        },
      },
    },
    {
      type: 'event',
      event: {
        type: 'user/message',
        seq: 3,
        data: { id: 'u2', source: { kind: 'skill-invocation', name: 'x' }, content: [{ type: 'text', text: '注入内容' }] },
      },
    },
  ]
}

describe('DSH session projection', () => {
  it('shows the recorded question and attaches this turn evidence', () => {
    const messages = projectEvents(entries(), [turn])
    expect(messages).toHaveLength(2)
    expect(messages[0]?.text).toBe('本轮问题')
    expect(messages[0]?.role).toBe('user')
    expect(messages[1]?.text).toBe('回答正文')
    expect(messages[1]?.citations[0]?.sourceId).toBe('a')
    expect(messages[1]?.citations[0]?.fingerprint).toBeUndefined()
    expect(messages[1]?.gaps[0]?.sourceId).toBe('b')
  })

  it('keeps unmatched native messages readable without citations', () => {
    const messages = projectEvents([
      {
        type: 'event',
        event: {
          type: 'user/message',
          seq: 1,
          data: { source: { kind: 'user' }, content: [{ type: 'text', text: '原生问题' }] },
        },
      },
    ], [])
    expect(messages[0]?.text).toBe('原生问题')
    expect(messages[0]?.citations).toHaveLength(0)
  })
})

describe('DSH turn outcomes', () => {
  function boundary(reason: Record<string, unknown>, turn = 1): SessionEventEntryLike[] {
    return [
      { type: 'event', event: { type: 'turn/start', seq: 1, data: { turn } } },
      {
        type: 'event',
        event: { type: 'user/message', seq: 2, data: { source: { kind: 'user', rpcId: 'req-1' }, content: [] } },
      },
      { type: 'event', event: { type: 'turn/end', seq: 3, data: { turn, reason } } },
    ]
  }

  it('marks a completed native turn as done', () => {
    const outcomes = projectTurnOutcomes(boundary({ kind: 'completed' }))
    expect(outcomes.get('req-1')).toEqual({ status: 'done' })
  })

  it('records the native failure reason', () => {
    const outcomes = projectTurnOutcomes(boundary({ kind: 'error', error: { code: 'X', message: 'boom' } }))
    expect(outcomes.get('req-1')?.status).toBe('error')
    expect(outcomes.get('req-1')?.error).toContain('boom')
  })
})
