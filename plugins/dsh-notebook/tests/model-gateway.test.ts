import { describe, expect, it } from 'vitest'
import { buildExchanges, generateReply, type ModelServices } from '../src/host/model-gateway.ts'

const turn = {
  history: [{ role: 'user' as const, text: '前一个问题' }],
  question: '本轮问题',
  evidence: [{ sourceId: 's1', sourceName: 'alpha.pdf', page: 3, text: '本轮证据原文' }],
  gaps: [{ sourceId: 's2', sourceName: 'beta.pdf', reason: '没有提取到可用文字' }],
}

function services(chunks: unknown[]): ModelServices {
  return {
    defaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'chat' }) },
    llm: {
      stream: async function* () {
        for (const chunk of chunks) yield chunk
      },
    },
  }
}

describe('model gateway', () => {
  it('formats evidence, gaps, history and the question', () => {
    const text = JSON.stringify(buildExchanges(turn))
    expect(text).toContain('资料 1')
    expect(text).toContain('alpha.pdf')
    expect(text).toContain('第 3 页')
    expect(text).toContain('证据缺口')
    expect(text).toContain('beta.pdf')
    expect(text).toContain('前一个问题')
    expect(text).toContain('本轮问题')
  })

  it('collects text deltas until a normal finish', async () => {
    const answer = await generateReply(services([
      { type: 'text-delta', text: '答' },
      { type: 'text-delta', text: '案' },
      { type: 'finish', reason: { kind: 'stop' } },
    ]), turn)
    expect(answer).toBe('答案')
  })

  it('maps a context failure to a stable error', async () => {
    await expect(generateReply(services([
      { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'too long' } } },
    ]), turn)).rejects.toMatchObject({ code: 'notebook/model-context-exceeded' })
  })

  it('rejects an incomplete or empty answer', async () => {
    await expect(generateReply(services([
      { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMITED', message: 'slow down' } } },
    ]), turn)).rejects.toMatchObject({ code: 'notebook/model-failed' })
    await expect(generateReply(services([
      { type: 'finish', reason: { kind: 'stop' } },
    ]), turn)).rejects.toMatchObject({ code: 'notebook/model-empty' })
  })

  it('rejects when DSH has no usable default model', async () => {
    const broken: ModelServices = {
      defaultModel: { currentSelection: () => ({ provider: '', model: '' }) },
      llm: { stream: async function* () { yield { type: 'finish', reason: { kind: 'stop' } } } },
    }
    await expect(generateReply(broken, turn)).rejects.toMatchObject({ code: 'notebook/model-unavailable' })
  })
})
