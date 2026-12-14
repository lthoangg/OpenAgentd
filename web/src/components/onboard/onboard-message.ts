/**
 * The message the ``/onboard`` form sends: ``/onboard`` and one line per
 * answer. The server loads the ``onboard`` skill for a message that starts
 * with it, and the skill reads the lines.
 */

export type OnboardReplies = 'short' | 'balanced' | 'detailed'

export interface OnboardAnswers {
  name: string
  work: string
  language: string
  replies: OnboardReplies | ''
  rules: string
}

/** One line: runs of whitespace (a textarea's line breaks too) become one space. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** The message for ``answers``, or ``null`` when nothing is answered (a bare ``/onboard`` would reopen the form). */
export function onboardMessage(answers: OnboardAnswers): string | null {
  const lines = [
    ['Call me', oneLine(answers.name)],
    ['Work', oneLine(answers.work)],
    ['Reply in', oneLine(answers.language)],
    ['Replies', answers.replies],
    ['Always/never', oneLine(answers.rules)],
  ]
    .filter(([, answer]) => answer !== '')
    .map(([label, answer]) => `- ${label}: ${answer}`)
  return lines.length > 0 ? ['/onboard', ...lines].join('\n') : null
}

/** The browser language's English name ("English", "Vietnamese"), or ``''`` when it has none. */
export function browserLanguageName(): string {
  try {
    const [code] = (navigator.language || '').split('-')
    return code ? (new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? '') : ''
  } catch {
    return ''
  }
}
