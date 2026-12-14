import { afterEach, describe, expect, it } from 'bun:test'

import { browserLanguageName, onboardMessage, type OnboardAnswers } from '@/components/onboard/onboard-message'

const EMPTY: OnboardAnswers = { name: '', work: '', language: '', replies: '', rules: '' }

describe('onboardMessage', () => {
  it('writes /onboard and one line per answer', () => {
    expect(onboardMessage({
      name: 'Alex',
      work: 'Backend engineer, mostly Rust',
      language: 'English',
      replies: 'short',
      rules: "Run the tests before saying it's done.",
    })).toBe([
      '/onboard',
      '- Call me: Alex',
      '- Work: Backend engineer, mostly Rust',
      '- Reply in: English',
      '- Replies: short',
      "- Always/never: Run the tests before saying it's done.",
    ].join('\n'))
  })

  it('leaves out the questions nobody answered', () => {
    expect(onboardMessage({ ...EMPTY, name: 'Alex', replies: 'detailed' })).toBe('/onboard\n- Call me: Alex\n- Replies: detailed')
    expect(onboardMessage({ ...EMPTY, name: '   ', rules: '\n ' })).toBeNull()
    expect(onboardMessage(EMPTY)).toBeNull()
  })

  it('puts a multi-line answer on one line', () => {
    expect(onboardMessage({ ...EMPTY, rules: 'Never push.\n\nAsk before deleting   files.\r\n' }))
      .toBe('/onboard\n- Always/never: Never push. Ask before deleting files.')
  })
})

describe('browserLanguageName', () => {
  const real = Object.getOwnPropertyDescriptor(window.navigator, 'language')
  const speak = (language: string) => Object.defineProperty(window.navigator, 'language', { value: language, configurable: true })
  afterEach(() => {
    if (real) Object.defineProperty(window.navigator, 'language', real)
  })

  it('names the language in English, whatever the region', () => {
    speak('vi')
    expect(browserLanguageName()).toBe('Vietnamese')
    speak('en-US')
    expect(browserLanguageName()).toBe('English')
    speak('pt-BR')
    expect(browserLanguageName()).toBe('Portuguese')
  })

  it('is empty when the browser gives no language', () => {
    speak('')
    expect(browserLanguageName()).toBe('')
  })
})
