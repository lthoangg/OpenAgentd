/**
 * A `memory` row says what the call does to which page, and opens to the
 * text it saves or removes.
 */
import { describe, expect, it } from 'bun:test'

import { getToolDisplay } from '@/components/ToolCall/display'

describe('memory tool row', () => {
  it('names the action and the page, and shows the saved text', () => {
    const d = getToolDisplay('memory', JSON.stringify({ action: 'save', page: 'preferences.md', text: '- Use Bun, not npm.' }))
    expect(d.headerTitle).toBe('save preferences.md')
    expect(d.formattedArgs).toBe('- Use Bun, not npm.')
  })

  it('reads as a save when the action is left out, and shows a rewrite’s whole page', () => {
    expect(getToolDisplay('memory', JSON.stringify({ page: 'user.md', text: '- Name: Hoang' })).headerTitle).toBe('save user.md')
    const rewrite = getToolDisplay('memory', JSON.stringify({ action: 'rewrite', page: 'projects/tv.md', content: '# TV\n\nFacts.' }))
    expect(rewrite.headerTitle).toBe('rewrite projects/tv.md')
    expect(rewrite.formattedArgs).toBe('# TV\n\nFacts.')
  })
})
