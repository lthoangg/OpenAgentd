/**
 * design/redesign.md → Stage icons and words: the transcript's cards and the
 * composer's menus head in sentence case (step 6.4 did the question and plan
 * cards). No tracked capitals over the goal check, its evidence, a Done when
 * line or a group of slash commands.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../components/${path}`, import.meta.url)), 'utf8')

describe('card and menu kickers', () => {
  for (const path of ['GoalClaimCard.tsx', 'DoneWhenRow.tsx', 'InputComposer/suggestions.tsx']) {
    it(`${path} heads in sentence case`, () => {
      expect(read(path)).not.toContain('label-caps')
    })
  }
})
