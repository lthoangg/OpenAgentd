/**
 * The web client against the backend's list of built-in tools
 * (`appv3/crates/agent/data/tools.json`, which a backend test holds to
 * `tool_registry.rs`). A tool added to the backend alone would reach the
 * transcript as a bare name with raw arguments. A tool the backend dropped
 * or renamed keeps no special case here: its rows in old sessions show as
 * any unknown tool's row.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { STEP_KIND } from '@/components/ReaderTurn/segments'

const contract = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../../appv3/crates/agent/data/tools.json', import.meta.url)), 'utf8'),
) as { tools: string[] }

const source = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8')

/** Tools whose call is drawn by a card of its own, not by a row header. */
const OWN_CARD: Record<string, string> = {
  ask_human: 'components/AskUser',
  update_goal: 'components/GoalClaimCard.tsx',
}

describe('built-in tools', () => {
  const display = source('components/ToolCall/display.tsx')

  it('gives every backend tool a row header or a card of its own', () => {
    const missing = contract.tools.filter((tool) => !(tool in OWN_CARD) && !display.includes(`name === '${tool}'`))
    // Add a `name === '<tool>'` branch to ToolCall/display.tsx, or name the
    // tool's card in OWN_CARD above.
    expect(missing).toEqual([])
    expect(contract.tools.length).toBeGreaterThanOrEqual(10)
  })

  it('keeps no card entry for a tool the backend dropped', () => {
    expect(Object.keys(OWN_CARD).filter((tool) => !contract.tools.includes(tool))).toEqual([])
  })

  it('counts every backend tool under a named group in Simple view, not "other"', () => {
    // Add the tool to STEP_KIND in components/ReaderTurn/segments.ts.
    expect(contract.tools.filter((tool) => !Object.hasOwn(STEP_KIND, tool))).toEqual([])
  })

  it('groups no tool the backend dropped, so its old rows count as "other"', () => {
    expect(Object.keys(STEP_KIND).filter((tool) => !contract.tools.includes(tool))).toEqual([])
  })
})
