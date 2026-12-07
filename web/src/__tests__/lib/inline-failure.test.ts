import { describe, expect, it } from 'bun:test'

import { inlineFailure } from '@/lib/inline-failure'

describe('inlineFailure', () => {
  // ModelSetupCard printed a provider's raw reply under the key field.
  it('shows the caller sentence and keeps machine text for Details', () => {
    expect(inlineFailure(new Error('HTTP 500: {"error":"upstream_timeout"}'), "Couldn't check the key.")).toEqual({
      sentence: "Couldn't check the key.",
      raw: 'HTTP 500: {"error":"upstream_timeout"}',
    })
  })

  it('keeps a sentence a person wrote, with nothing behind Details', () => {
    expect(inlineFailure(new Error('That folder is already a workspace.'), "Couldn't use that folder.")).toEqual({
      sentence: 'That folder is already a workspace.',
      raw: null,
    })
  })

  it('falls back when there is nothing to say', () => {
    expect(inlineFailure(undefined, "Couldn't open the folder picker.")).toEqual({ sentence: "Couldn't open the folder picker.", raw: null })
  })
})
