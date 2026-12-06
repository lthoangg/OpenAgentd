import { afterEach, describe, expect, it } from 'bun:test'
import { stripOf, useProblemStripStore, type Problem } from '@/stores/useProblemStripStore'

afterEach(() => useProblemStripStore.setState({ problems: {} }))

const update: Problem = { severity: 'info', text: 'OpenAgentd 4.0 is ready', actions: [{ label: 'Restart to update', run: () => {} }] }
const offline: Problem = { severity: 'error', text: 'Mac mini is offline.', actions: [{ label: 'Switch computer', run: () => {} }] }
const key: Problem = { severity: 'warn', text: 'Your Anthropic key stopped working.' }

describe('stripOf', () => {
  it('is nothing when all is well', () => {
    expect(stripOf([])).toBeNull()
  })

  it('makes one strip of two problems, the worse first, with its actions', () => {
    const strip = stripOf([update, offline])
    expect(strip?.severity).toBe('error')
    expect(strip?.text).toBe('Mac mini is offline. · OpenAgentd 4.0 is ready')
    expect(strip?.actions?.map((a) => a.label)).toEqual(['Switch computer'])
    expect(stripOf([update, key, offline])?.text).toBe('Mac mini is offline. · Your Anthropic key stopped working. · OpenAgentd 4.0 is ready')
  })

  it('keeps a problem until its source clears it', () => {
    const { publish } = useProblemStripStore.getState()
    publish('update', update)
    expect(Object.keys(useProblemStripStore.getState().problems)).toEqual(['update'])
    publish('update', null)
    expect(useProblemStripStore.getState().problems).toEqual({})
  })
})
