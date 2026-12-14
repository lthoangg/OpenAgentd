/**
 * Agent profile endpoints of the API client: what each call sends, and how a
 * refusal reads.
 */
import { describe, expect, it } from 'bun:test'

import { ApiValidationError, deleteAgentProfile, listAgentProfiles, postAgentChat, saveAgentProfile } from '@/api/client'
import { restoreFetchAfterEach } from '@/__tests__/helpers/rest/fetch'

restoreFetchAfterEach()

function answerWith(body: unknown, status = 200) {
  const calls: { url: string; init?: RequestInit }[] = []
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return Promise.resolve(new Response(JSON.stringify(body), { status }))
  }) as typeof fetch
  return calls
}

describe('listAgentProfiles', () => {
  it('reads the profiles of a workspace', async () => {
    const body = { profiles: [{ name: 'openagentd', is_default: true }] }
    const calls = answerWith(body)

    expect(await listAgentProfiles('/repo/app')).toEqual(body)
    expect(calls[0].url).toBe('/api/agent-profiles?workspace=%2Frepo%2Fapp')
  })

  it('leaves the workspace out when there is none', async () => {
    const calls = answerWith({ profiles: [] })
    await listAgentProfiles(null)
    expect(calls[0].url).toBe('/api/agent-profiles')
  })

  it('throws the server\'s reason when the list is refused', async () => {
    answerWith({ detail: 'workspace is not allowed' }, 403)
    const error = await listAgentProfiles('/x').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiValidationError)
    expect((error as Error).message).toBe('workspace is not allowed')
  })
})

describe('saveAgentProfile', () => {
  it('puts the profile as JSON and returns the saved one', async () => {
    const saved = { name: 'media', description: 'Makes media.', source: 'global' }
    const calls = answerWith(saved)
    const body = { scope: 'global' as const, name: 'media', description: 'Makes media.', tools: null, user_invocable: true }

    expect(await saveAgentProfile(body)).toEqual(saved as never)
    expect(calls[0].url).toBe('/api/agent-profiles')
    expect(calls[0].init?.method).toBe('PUT')
    expect(JSON.parse(String(calls[0].init?.body))).toEqual(body)
  })

  it('throws the server\'s reason when the profile is refused', async () => {
    answerWith({ detail: 'a name has lowercase letters, digits and -' }, 400)
    await expect(saveAgentProfile({ scope: 'global', name: 'Media!', description: 'x' })).rejects.toThrow('a name has lowercase letters, digits and -')
  })
})

describe('deleteAgentProfile', () => {
  it('names the scope, the workspace and the profile in the query', async () => {
    const calls = answerWith({ status: 'ok' })
    await deleteAgentProfile({ scope: 'project', workspace: '/repo/app', name: 'media' })
    expect(calls[0].url).toBe('/api/agent-profiles?scope=project&workspace=%2Frepo%2Fapp&name=media')
    expect(calls[0].init?.method).toBe('DELETE')
  })

  it('leaves the workspace out of a global delete', async () => {
    const calls = answerWith({ status: 'ok' })
    await deleteAgentProfile({ scope: 'global', name: 'media' })
    expect(calls[0].url).toBe('/api/agent-profiles?scope=global&name=media')
  })
})

describe('postAgentChat', () => {
  it('sends the chosen profile with the first message', async () => {
    let form: FormData | undefined
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
      form = init?.body as FormData
      return Promise.resolve(new Response(JSON.stringify({ status: 'ok', session_id: 's1' })))
    }) as typeof fetch

    await postAgentChat('hi', null, false, '/repo/app', undefined, undefined, undefined, false, undefined, false, null, false, 'media')
    expect(form?.get('agent_profile')).toBe('media')
  })

  it('leaves it out when no profile is chosen', async () => {
    let form: FormData | undefined
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
      form = init?.body as FormData
      return Promise.resolve(new Response(JSON.stringify({ status: 'ok', session_id: 's1' })))
    }) as typeof fetch

    await postAgentChat('hi', null, false, '/repo/app')
    expect(form?.has('agent_profile')).toBe(false)
  })
})
