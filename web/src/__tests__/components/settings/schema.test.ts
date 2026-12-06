import { describe, it, expect } from 'bun:test'
import {
  modelSchema,
  validateModel,
  validateSkillForm,
  validateSkillDraft,
} from '@/components/settings/schema'

// ── modelSchema ─────────────────────────────────────────────────────────────

describe('modelSchema', () => {
  it.each([
    'openai:gpt-5.4',
    'googlegenai:gemini-3.1-pro-preview',
    'nvidia:stepfun-ai/step-3.5-flash',
    'zai:glm-5-turbo',
  ])('accepts %p', (model) => {
    expect(modelSchema.safeParse(model).success).toBe(true)
  })

  it.each(['', 'nohost', ':missing-provider', 'provider:', 'has spaces:xx'])(
    'rejects %p',
    (model) => {
      expect(modelSchema.safeParse(model).success).toBe(false)
    }
  )
})

describe('validateModel', () => {
  it('empty + required → Required', () => {
    expect(validateModel('', { required: true })).toBe('Required')
  })
  it('empty + optional → null', () => {
    expect(validateModel('')).toBeNull()
  })
  it('malformed → error string', () => {
    expect(validateModel('foo')).toBeTruthy()
  })
  it('good → null', () => {
    expect(validateModel('openai:gpt-5.4', { required: true })).toBeNull()
  })
  it('well-formed but not in the provider model list → plain-language message', () => {
    expect(validateModel('openai:nope', { validValues: ['openai:gpt-5.4'] })).toBe(
      "This model isn't in your provider's model list",
    )
    expect(validateModel('openai:gpt-5.4', { validValues: ['openai:gpt-5.4'] })).toBeNull()
  })
})

describe('validateSkillForm', () => {
  it('accepts a minimal skill', () => {
    const res = validateSkillForm({ name: 'research', description: 'Does research.' })
    expect(res).toBeNull()
  })

  it('rejects empty description', () => {
    const res = validateSkillForm({ name: 'x', description: '' })
    expect(res?.description).toBeTruthy()
  })
})

describe('validateSkillDraft', () => {
  it('null on valid', () => {
    const raw = `---
name: research
description: Does web research.
---

Body.
`
    expect(validateSkillDraft(raw)).toBeNull()
  })

  it('flags missing description', () => {
    const raw = `---
name: research
---

Body.
`
    const res = validateSkillDraft(raw)
    expect(res?.description).toBeTruthy()
  })
})
