import { describe, expect, it } from 'bun:test'
import { approvalContent } from '@/components/Approval/approval-content'

/** Every string and number anywhere in a call's arguments. */
function leaves(value: unknown): string[] {
  if (value === null || typeof value !== 'object') return [String(value)]
  return Object.values(value).flatMap(leaves)
}

describe('approvalContent', () => {
  it('names the connector and its tool once, and shows what would be sent to it', () => {
    const content = approvalContent({
      tool: 'mcp',
      subject: 'gmail / send_email',
      arguments: { action: 'call', server: 'gmail', tool: 'send_email', arguments: { to: 'team@example.com', subject: 'Ready', body: 'One.\n\nTwo.' } },
    })
    expect(content.title).toBe('Allow gmail / send_email?')
    expect(content.subject).toBeNull()
    expect(content.rows).toEqual([
      { name: 'to', text: 'team@example.com', code: false },
      { name: 'subject', text: 'Ready', code: false },
      { name: 'body', text: 'One.\n\nTwo.', code: false },
    ])
  })

  it('shows the folder a command runs in, and keeps the model\'s own description apart', () => {
    const content = approvalContent({
      tool: 'shell',
      subject: 'rm -rf .',
      arguments: { command: 'rm -rf .', workdir: '/repo/build', background: true, description: 'Clean up' },
    })
    expect(content.subject).toBe('rm -rf .')
    expect(content.rows).toEqual([
      { name: 'workdir', text: '/repo/build', code: false },
      { name: 'background', text: 'true', code: true },
    ])
    expect(content.description).toBe('Clean up')
  })

  it('shows a patch: its files, then its text', () => {
    const content = approvalContent({ tool: 'patch', subject: 'update a.rs', arguments: { patch_text: '*** Begin Patch\n-a\n+b' } })
    expect(content.subject).toBe('update a.rs')
    expect(content.rows).toEqual([{ name: 'patch', text: '*** Begin Patch\n-a\n+b', code: true }])
  })

  it('does not say an address twice', () => {
    const content = approvalContent({ tool: 'web', subject: 'https://x', arguments: { url: 'https://x' } })
    expect(content.subject).toBeNull()
    expect(content.rows).toEqual([{ name: 'url', text: 'https://x', code: false }])
  })

  it.each([
    { tool: 'mcp', subject: 'db / query', arguments: { action: 'call', server: 'db', tool: 'query', arguments: { sql: 'DROP TABLE users', params: [1, { deep: 'two' }] }, extra: 'three' } },
    { tool: 'mcp', subject: 'db / query', arguments: { action: 'call', server: 'db', tool: 'query', arguments: 'not an object' } },
    { tool: 'shell', subject: 'make', arguments: { command: 'make', stop: 4, timeout: 90 } },
    { tool: 'custom_tool', subject: 'custom_tool', arguments: { a: { b: ['c', 5] } } },
  ])('leaves nothing out of a $tool call', (card) => {
    const content = approvalContent(card)
    const shown = [content.title, content.subject, content.description, ...content.rows.map((row) => `${row.name} ${row.text}`)].join('\n')
    for (const leaf of leaves(card.arguments).filter((leaf) => leaf !== 'call')) expect(shown).toContain(leaf)
  })
})
