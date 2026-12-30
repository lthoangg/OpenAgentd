/** What an undo or a failed Retry puts back in the composer. */
import { describe, expect, it } from 'bun:test'
import { promptDraft } from '@/stores/useAgentStore/prompt-draft'

describe('promptDraft', () => {
  it('keeps the @file mentions, and only uploads as attachments: a mention attaches its own file', () => {
    const upload = { original_name: 'shot.png' }
    expect(promptDraft({ content: 'see @a.ts', extra: { mentions: ['a.ts'] }, attachments: [upload, { original_name: 'a.ts', source: 'mention' }] }))
      .toEqual({ content: 'see @a.ts', mentions: ['a.ts'], attachments: [upload] })
  })

  it('gives nothing back for a turn a goal started: its text is a hidden reminder', () => {
    expect(promptDraft({ content: '<goal_reminder turn="2">', extra: { goal_turn: { turn: 2, max_turns: 50 } } })).toBeNull()
  })
})
