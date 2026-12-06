import { describe, it, expect } from 'bun:test'
import {
  splitFrontmatter,
  contentEquals,
} from '@/components/settings/frontmatter'

describe('splitFrontmatter', () => {
  it('returns empty fm when no --- delimiter', () => {
    const { fm, body } = splitFrontmatter('plain body\nwith lines')
    expect(fm).toBe('')
    expect(body).toBe('plain body\nwith lines')
  })

  it('extracts fm and body', () => {
    const raw = '---\nname: alpha\nrole: lead\n---\n\nbody text\n'
    const { fm, body } = splitFrontmatter(raw)
    expect(fm).toContain('name: alpha')
    expect(fm).toContain('role: lead')
    expect(body).toBe('body text\n')
  })

  it('handles CRLF line endings', () => {
    const raw = '---\r\nname: x\r\n---\r\nbody\r\n'
    const { fm, body } = splitFrontmatter(raw)
    expect(fm).toContain('name: x')
    expect(body).toContain('body')
  })
})

describe('contentEquals', () => {
  it('returns true for byte-identical input', () => {
    const raw = '---\nname: a\nrole: lead\n---\n\nbody\n'
    expect(contentEquals(raw, raw)).toBe(true)
  })

  it('ignores tools list ordering', () => {
    const a = '---\nname: a\nrole: lead\ntools:\n  - date\n  - shell\n  - ls\n  - read\n  - write\n---\n\nbody\n'
    const b = '---\nname: a\nrole: lead\ntools:\n  - date\n  - ls\n  - read\n  - shell\n  - write\n---\n\nbody\n'
    expect(contentEquals(a, b)).toBe(true)
  })

  it('ignores mcp list ordering', () => {
    const a = '---\nname: a\nrole: member\nmcp:\n  - b\n  - a\n---\n\nbody\n'
    const b = '---\nname: a\nrole: member\nmcp:\n  - a\n  - b\n---\n\nbody\n'
    expect(contentEquals(a, b)).toBe(true)
  })

  it('detects tool-set changes', () => {
    const a = '---\nname: a\nrole: lead\ntools:\n  - date\n  - shell\n---\n\nbody\n'
    const b = '---\nname: a\nrole: lead\ntools:\n  - date\n---\n\nbody\n'
    expect(contentEquals(a, b)).toBe(false)
  })

  it('detects scalar changes', () => {
    const a = '---\nname: a\nrole: lead\nmodel: x\n---\n\nbody\n'
    const b = '---\nname: a\nrole: lead\nmodel: y\n---\n\nbody\n'
    expect(contentEquals(a, b)).toBe(false)
  })

  it('tolerates body trailing whitespace differences', () => {
    const a = '---\nname: a\nrole: lead\n---\n\nbody\n'
    const b = '---\nname: a\nrole: lead\n---\n\nbody\n\n\n'
    expect(contentEquals(a, b)).toBe(true)
  })

  it('detects body changes', () => {
    const a = '---\nname: a\nrole: lead\n---\n\nbody one\n'
    const b = '---\nname: a\nrole: lead\n---\n\nbody two\n'
    expect(contentEquals(a, b)).toBe(false)
  })

  it('round-trips toggle: remove tool then add back', () => {
    // Disk content: user's authoring order.
    const onDisk =
      '---\nname: orchestrator\nrole: lead\nmodel: openai:gpt-5.4\ntools:\n  - date\n  - shell\n  - ls\n  - read\n  - write\n---\n\nYou are the lead.\n'
    // Form re-emits sorted.  Different order, same set.
    const reemitted =
      '---\nname: orchestrator\nrole: lead\nmodel: openai:gpt-5.4\ntools:\n  - date\n  - ls\n  - read\n  - shell\n  - write\n---\n\nYou are the lead.\n'
    expect(contentEquals(onDisk, reemitted)).toBe(true)
  })
})
