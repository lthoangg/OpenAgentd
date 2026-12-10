import { describe, expect, test } from 'bun:test'
import { planDiffBlocks, planDiffSections, type PlanDiffBlock } from '@/components/PlanReview/plan-diff'

const lines = (n: number, prefix = 'line') => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`)

function changes(blocks: PlanDiffBlock[]) {
  return blocks.flatMap((b) => (b.kind === 'change' ? [{ section: b.sections.join(', '), lines: b.lines.map((l) => `${l.type[0]} ${l.value}`) }] : []))
}

function shape(blocks: PlanDiffBlock[]) {
  return blocks.map((b) => `${b.kind}:${b.lines.length}`)
}

describe('planDiffBlocks: sections', () => {
  test('names a change by the heading above it', () => {
    const old = '# Ship it\n\n## Approach\n1. Build\n\n## Done\nTests pass'
    const next = '# Ship it\n\n## Approach\n1. Build\n2. Test\n\n## Done\nTests pass'
    expect(changes(planDiffBlocks(old, next))).toEqual([{ section: 'Approach', lines: ['a 2. Test'] }])
  })

  test('a paragraph with a bold label is its own section until the next blank line', () => {
    const old = '# Plan\n\n**Constraints.**\n- Bun 1.4\n\n**Out of scope.** Mobile.\n\nTrailing text'
    const next = '# Plan\n\n**Constraints.**\n- Bun 1.4\n- Zig 0.17\n\n**Out of scope.** Mobile.\n\nTrailing words'
    expect(changes(planDiffBlocks(old, next)).map((c) => c.section)).toEqual(['Constraints', 'Plan'])
  })

  test('a changed table row adds its first cell to the section', () => {
    const old = '## Steps\n\n| # | Step |\n|---|---|\n| 1 | Build |\n| 2 [P] | Test |'
    const next = '## Steps\n\n| # | Step |\n|---|---|\n| 1 | Build |\n| 2 [P] | Test it |'
    expect(changes(planDiffBlocks(old, next)).map((c) => c.section)).toEqual(['Steps · row 2 [P]'])
  })

  test('a removed line is named from the old text, an added one from the new', () => {
    const old = '# Plan\n\n## Risks\nNone\n\n## Done\nok'
    const next = '# Plan\n\n## Done\nok'
    expect(changes(planDiffBlocks(old, next))).toEqual([{ section: 'Risks', lines: ['r ## Risks', 'r None', 'r '] }])
  })

  test('one run of changes across sections names each of them', () => {
    const blocks = planDiffBlocks('## A\nx\n## B\ny', '## A\nx2\n## B2\ny2')
    expect(blocks.filter((b) => b.kind === 'change')).toHaveLength(1)
    expect(new Set(planDiffSections(blocks).map((s) => s.section))).toEqual(new Set(['A', 'B', 'B2']))
  })

  test('lines above any heading use the title, else "Plan"', () => {
    expect(changes(planDiffBlocks('intro\n# Title\nbody', 'intro!\n# Title\nbody'))[0].section).toBe('Plan')
    expect(changes(planDiffBlocks('# Title\nbody', '# Title\nbody 2'))[0].section).toBe('Title')
  })

  test('a heading inside a code fence is not a heading', () => {
    const old = '## Real\n```\n# not a heading\nold\n```'
    const next = '## Real\n```\n# not a heading\nnew\n```'
    expect(changes(planDiffBlocks(old, next))[0].section).toBe('Real')
  })

  test('strips Markdown from a section name', () => {
    expect(changes(planDiffBlocks('## The `api` **crate**\na', '## The `api` **crate**\nb'))[0].section).toBe('The api crate')
  })
})

describe('planDiffBlocks: folds', () => {
  test('identical texts have no blocks', () => {
    expect(planDiffBlocks('# A\nb', '# A\nb')).toEqual([])
  })

  test('folds a long unchanged run between changes down to 2 lines each side', () => {
    const old = ['a', ...lines(10), 'b'].join('\n')
    const next = ['A', ...lines(10), 'B'].join('\n')
    expect(shape(planDiffBlocks(old, next))).toEqual(['change:2', 'context:2', 'fold:6', 'context:2', 'change:2'])
  })

  test('keeps a run of 6 or fewer between changes', () => {
    const old = ['a', ...lines(6), 'b'].join('\n')
    const next = ['A', ...lines(6), 'B'].join('\n')
    expect(shape(planDiffBlocks(old, next))).toEqual(['change:2', 'context:6', 'change:2'])
  })

  test('keeps only the 2 lines next to a change at the start and end', () => {
    const old = [...lines(5, 'top'), 'x', ...lines(5, 'end')].join('\n')
    const next = [...lines(5, 'top'), 'y', ...lines(5, 'end')].join('\n')
    expect(shape(planDiffBlocks(old, next))).toEqual(['fold:3', 'context:2', 'change:2', 'context:2', 'fold:3'])
  })

  test('does not fold a single line at an edge', () => {
    expect(shape(planDiffBlocks('a\nb\nc\nx', 'a\nb\nc\ny'))).toEqual(['context:3', 'change:2'])
  })

  test('numbers each block from where it starts in the old and the new text', () => {
    const old = [...lines(5, 'top'), 'x', 'tail'].join('\n')
    const next = [...lines(5, 'top'), 'new', 'y', 'tail'].join('\n')
    const change = planDiffBlocks(old, next).find((b) => b.kind === 'change')!
    expect([change.oldStart, change.newStart]).toEqual([6, 6])
    const tail = planDiffBlocks(old, next).at(-1)!
    expect([tail.kind, tail.oldStart, tail.newStart]).toEqual(['context', 7, 8])
  })
})

describe('planDiffSections', () => {
  test('lists each changed section once, in order, pointing at its first change', () => {
    const old = '## A\nx\n\n## B\ny\n\n## C\nz'
    const next = '## A\nx2\n\n## B\ny\n\n## C\nz2'
    const blocks = planDiffBlocks(old, next)
    const sections = planDiffSections(blocks)
    expect(sections.map((s) => s.section)).toEqual(['A', 'C'])
    const second = blocks.find((b) => b.kind === 'change' && b.id === sections[1].id)
    expect(second?.kind === 'change' && second.sections).toEqual(['C'])
  })
})
