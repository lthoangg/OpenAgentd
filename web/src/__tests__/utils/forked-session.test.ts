import { describe, expect, it } from 'bun:test'

import type { ContentBlock, MessageResponse } from '@/api/types'
import { forkedFromOf, forkedRowsLabel, splitForkedPrefix } from '@/utils/forked-session'
import { parseAgentBlocks } from '@/utils/messages'

const SENDER = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'

let seq = 0
function row(overrides: Partial<MessageResponse>): MessageResponse {
  seq += 1
  return {
    id: `m${seq}`,
    seq,
    role: 'assistant',
    content: 'hello',
    reasoning_content: null,
    tool_calls: null,
    tool_call_id: null,
    name: null,
    extra: null,
    created_at: new Date(2026, 0, 1, 0, 0, seq).toISOString(),
    attachments: null,
    ...overrides,
  }
}
const forked = { forked_from: SENDER }
const block = (id: string, extra?: Record<string, unknown>): ContentBlock => ({ id, type: 'text', content: id, extra })

describe('forkedFromOf', () => {
  it('reads the sender id, and nothing for an absent or odd value', () => {
    expect(forkedFromOf(forked)).toBe(SENDER)
    expect(forkedFromOf(null)).toBeNull()
    expect(forkedFromOf(undefined)).toBeNull()
    expect(forkedFromOf({})).toBeNull()
    expect(forkedFromOf({ forked_from: '' })).toBeNull()
    expect(forkedFromOf({ forked_from: 7 })).toBeNull()
  })
})

describe('splitForkedPrefix', () => {
  it('takes the consecutive copied blocks at the top and leaves the session’s own', () => {
    const blocks = [block('a', forked), block('b', forked), block('c'), block('d', forked)]
    const { fork, rest } = splitForkedPrefix(blocks)
    expect(fork).toEqual({ senderSessionId: SENDER, rows: 2 })
    // A copied-looking block after the session's own is not part of the prefix.
    expect(rest.map((b) => b.id)).toEqual(['c', 'd'])
  })

  it('counts the rows a block stands for, so a tool call and its result are two', () => {
    const { fork } = splitForkedPrefix([block('a', { ...forked, forked_rows: 2 }), block('b', { ...forked, forked_rows: 0 }), block('c', { ...forked, forked_rows: 1 })])
    expect(fork?.rows).toBe(3)
  })

  it('returns the same array for a session with no copied rows, and for an empty one', () => {
    const blocks = [block('a'), block('b', { model: 'openai:gpt-5' })]
    expect(splitForkedPrefix(blocks)).toEqual({ fork: null, rest: blocks })
    expect(splitForkedPrefix(blocks).rest).toBe(blocks)
    const empty: ContentBlock[] = []
    expect(splitForkedPrefix(empty)).toEqual({ fork: null, rest: empty })
  })

  it('leaves nothing after a session that only has its copy', () => {
    const { fork, rest } = splitForkedPrefix([block('a', forked)])
    expect(fork?.rows).toBe(1)
    expect(rest).toEqual([])
  })
})

describe('forkedRowsLabel', () => {
  it('says message or messages, and marks a count that older pages may add to', () => {
    expect(forkedRowsLabel(1, false)).toBe('1 message')
    expect(forkedRowsLabel(12, false)).toBe('12 messages')
    expect(forkedRowsLabel(12, true)).toBe('12+ messages')
    expect(forkedRowsLabel(1, true)).toBe('1+ messages')
    expect(forkedRowsLabel(0, false)).toBe('1 message')
  })
})

describe('parseAgentBlocks with copied rows', () => {
  const toolCall = { id: 'call-1', type: 'function', function: { name: 'read', arguments: '{}' } }

  it('marks every block a copied row makes, and counts the rows, results included', () => {
    const blocks = parseAgentBlocks([
      row({ role: 'user', content: 'look at it', extra: forked }),
      row({ role: 'assistant', content: 'on it', tool_calls: [toolCall], extra: forked }),
      row({ role: 'tool', content: 'file text', tool_call_id: 'call-1', name: 'read', extra: forked }),
      row({ role: 'assistant', content: 'done', extra: forked }),
      row({ role: 'user', content: 'now continue' }),
      row({ role: 'assistant', content: 'continuing' }),
    ])
    const { fork, rest } = splitForkedPrefix(blocks)
    expect(fork).toEqual({ senderSessionId: SENDER, rows: 4 })
    expect(rest.map((b) => [b.type, b.content])).toEqual([['user', 'now continue'], ['text', 'continuing']])
    // The session's own rows carry no mark.
    expect(rest.every((b) => b.extra?.forked_from === undefined)).toBe(true)
  })

  it('keeps the mark on a user row’s other extras and on a copied summary', () => {
    const [user, summary] = parseAgentBlocks([
      row({ role: 'user', content: 'hi', extra: { ...forked, mentions: ['a.ts'] } }),
      row({ role: 'user', kind: 'summary', content: 'earlier work', extra: forked }),
    ])
    expect(user.extra).toMatchObject({ forked_from: SENDER, mentions: ['a.ts'] })
    expect(summary.type).toBe('compaction')
    expect(forkedFromOf(summary.extra)).toBe(SENDER)
  })

  it('adds nothing to a session without copied rows', () => {
    const blocks = parseAgentBlocks([row({ role: 'user', content: 'hi' }), row({ role: 'assistant', content: 'hello' })])
    expect(blocks.some((b) => b.extra && 'forked_from' in b.extra)).toBe(false)
    expect(blocks.some((b) => b.extra && 'forked_rows' in b.extra)).toBe(false)
    expect(splitForkedPrefix(blocks).fork).toBeNull()
  })
})
