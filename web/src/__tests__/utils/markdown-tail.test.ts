import { describe, expect, it } from 'bun:test'
import { settleTail } from '@/utils/markdown-tail'

describe('settleTail: bold and code', () => {
  it.each([
    ['Each key gets **60 req', 'Each key gets **60 req**'],
    ['Each key gets **60 ', 'Each key gets **60**'],
    ['Each key gets **60*', 'Each key gets **60**'],
    ['Each key gets **60**', 'Each key gets **60**'],
    ['Each key gets **', 'Each key gets '],
    ['Each key gets *', 'Each key gets '],
    ['Run `cargo ne', 'Run `cargo ne`'],
    ['Run `', 'Run '],
    ['Run ``a ` b', 'Run ``a ` b``'],
    ['**Run `cargo', '**Run `cargo`**'],
    ['`a ** b` and more', '`a ** b` and more'],
    ['2 \\** 3', '2 \\** 3'],
    ['2 ** 3 is', '2 ** 3 is'],
    ['done **one** and **two', 'done **one** and **two**'],
    ['- **Item', '- **Item**'],
  ])('%j is drawn as %j', (text, drawn) => {
    expect(settleTail(`Before.\n\n${text}`)).toBe(`Before.\n\n${drawn}`)
  })

  it('leaves the bullet of a new item alone', () => {
    expect(settleTail('* one\n*')).toBe('* one\n*')
  })

  it('leaves code in a fence as it is written', () => {
    const text = '```c\nint **p = `'
    expect(settleTail(text)).toBe(text)
    expect(settleTail('```')).toBe('```')
    expect(settleTail('```c\nx\n```\n**a')).toBe('```c\nx\n```\n**a**')
  })
})

describe('settleTail: tables', () => {
  const head = 'Before.\n\n'
  const table = '| Route | Limit |\n|---|---|\n| /chat | 60 |\n'

  it('shows a table once its second row is in, never the bars of its first', () => {
    expect(settleTail(`${head}| Ro`)).toBe(head)
    expect(settleTail(`${head}| Route | Limit |\n`)).toBe(head)
    expect(settleTail(`${head}| Route | Limit |\n|--`)).toBe(head)
    expect(settleTail(`${head}| Route | Limit |\n|---|---|\n`)).toBe(`${head}| Route | Limit |\n|---|---|\n`)
  })

  it('adds each row whole', () => {
    expect(settleTail(`${head}${table}| /files | on`)).toBe(head + table)
    expect(settleTail(`${head}${table}| /files | one |\n`)).toBe(`${head}${table}| /files | one |\n`)
  })

  it('goes on after the table', () => {
    expect(settleTail(`${head}${table}\nThen **th`)).toBe(`${head}${table}\nThen **th**`)
  })
})
