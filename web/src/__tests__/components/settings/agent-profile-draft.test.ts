/**
 * The agent editor's form: what a profile becomes as a draft, what a draft
 * must satisfy, and the body it saves.
 */
import { describe, expect, it } from 'bun:test'

import {
  BLANK_DRAFT,
  draftFromProfile,
  draftPath,
  draftProblems,
  saveBodyOf,
} from '@/components/settings/agent-profile-draft'
import { profile } from '@/__tests__/helpers/agent-profiles/profiles'

describe('draftFromProfile', () => {
  it('reads every field of a profile, tools as a choice only when it lists some', () => {
    expect(draftFromProfile(profile('media', {
      source: 'project', description: 'Makes media.', model: 'p:m', thinking_level: 'high',
      tools: ['read', 'shell'], skills: ['image-brief'], connectors: ['media-api'],
      user_invocable: false, instructions: 'Be careful.',
    }))).toEqual({
      name: 'media', scope: 'project', description: 'Makes media.', model: 'p:m', thinkingLevel: 'high',
      userInvocable: false, modelInvocable: true, allTools: false, tools: ['read', 'shell'],
      skills: ['image-brief'], connectors: ['media-api'], instructions: 'Be careful.',
    })
  })

  it('treats null tools as every tool and a plugin profile as one to save globally', () => {
    const draft = draftFromProfile(profile('media', { source: 'plugin', plugin: 'media-generation', tools: null, connectors: null }))
    expect(draft.allTools).toBe(true)
    expect(draft.tools).toEqual([])
    expect(draft.connectors).toEqual([])
    expect(draft.scope).toBe('global')
  })
})

describe('draftProblems', () => {
  const ok = { ...BLANK_DRAFT, name: 'media', description: 'Makes media.' }

  it('accepts a named, described profile', () => {
    expect(draftProblems(ok, [])).toEqual({})
  })

  it('wants a name of lowercase letters, digits and dashes', () => {
    expect(draftProblems({ ...ok, name: '' }, []).name).toBe('Give it a name.')
    expect(draftProblems({ ...ok, name: 'Media Maker' }, []).name).toBe('Use lowercase letters, digits and dashes.')
    expect(draftProblems({ ...ok, name: '-media' }, []).name).toBe('Use lowercase letters, digits and dashes.')
  })

  it('wants a description, since it is what tells other agents when to use it', () => {
    expect(draftProblems({ ...ok, description: '  ' }, []).description).toBe('Say when another agent should hand it work.')
  })

  it('refuses a chosen tool list with no tool in it, since an agent with none cannot run', () => {
    expect(draftProblems({ ...ok, allTools: false, tools: [] }, []).tools).toBe('Add a tool, or choose All tools.')
    expect(draftProblems({ ...ok, allTools: false, tools: ['read'] }, [])).toEqual({})
  })

  it('refuses a name already used where it will be saved, except its own', () => {
    const taken = [profile('media', { source: 'project' })]
    expect(draftProblems({ ...ok, scope: 'project' }, taken).name).toBe('A project agent named media already exists.')
    expect(draftProblems({ ...ok, scope: 'global' }, taken).name).toBeUndefined()
    expect(draftProblems({ ...ok, scope: 'project' }, taken, { scope: 'project', name: 'media' }).name).toBeUndefined()
  })

  it('names the global folder when the clash is there', () => {
    expect(draftProblems(ok, [profile('media')]).name).toBe('A global agent named media already exists.')
  })
})

describe('saveBodyOf', () => {
  it('writes null for every tool and every connector when none are chosen', () => {
    const body = saveBodyOf({ ...BLANK_DRAFT, name: 'media', description: 'd', scope: 'global' }, { workspace: '/repo' })
    expect(body).toMatchObject({ scope: 'global', name: 'media', tools: null, connectors: null, skills: [], model: null })
    expect(body.workspace).toBeUndefined()
  })

  it('sends the workspace only for a project profile, and the tools only when chosen', () => {
    const body = saveBodyOf({ ...BLANK_DRAFT, name: 'media', description: 'd', scope: 'project', allTools: false, tools: ['read'] }, { workspace: '/repo' })
    expect(body.workspace).toBe('/repo')
    expect(body.tools).toEqual(['read'])
  })

  it('asks the server to remove the old file when the name changed, and keeps disallowed tools', () => {
    const original = profile('media', { disallowed_tools: ['team'] })
    const body = saveBodyOf({ ...draftFromProfile(original), name: 'video' }, { workspace: null, original })
    expect(body.previous_name).toBe('media')
    expect(body.disallowed_tools).toEqual(['team'])
  })

  it('names the edited profile when the name stayed, and not when the file moves scope or copies a plugin', () => {
    const original = profile('media')
    expect(saveBodyOf(draftFromProfile(original), { workspace: null, original }).previous_name).toBe('media')
    expect(saveBodyOf({ ...draftFromProfile(original), name: 'video', scope: 'project' }, { workspace: '/r', original }).previous_name).toBeUndefined()
    const fromPlugin = profile('media', { source: 'plugin', plugin: 'kit' })
    expect(saveBodyOf({ ...draftFromProfile(fromPlugin), scope: 'global' }, { workspace: null, original: fromPlugin }).previous_name).toBeUndefined()
  })

  it('trims the text and drops an empty model', () => {
    const body = saveBodyOf({ ...BLANK_DRAFT, name: ' media ', description: ' d ', instructions: 'x\n', model: '' }, { workspace: null })
    expect(body).toMatchObject({ name: 'media', description: 'd', instructions: 'x\n', model: null })
  })
})

describe('draftPath', () => {
  it('shows where Save writes: the project folder or the global one', () => {
    expect(draftPath('project', 'media')).toBe('.agents/agents/media.md')
    expect(draftPath('global', 'media')).toBe('~/.config/openagentd/agents/media.md')
  })

  it('shows a placeholder until it is named', () => {
    expect(draftPath('global', '')).toBe('~/.config/openagentd/agents/<name>.md')
  })
})
