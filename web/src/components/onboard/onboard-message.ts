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
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** ``/command`` and a ``- Label: answer`` line per answered question, the
 *  shape a skill's form sends; an empty answer has no line. */
export function formMessage(command: string, answers: [label: string, answer: string][]): string {
  const lines = answers.map(([label, answer]) => [label, oneLine(answer)]).filter(([, answer]) => answer !== '').map(([label, answer]) => `- ${label}: ${answer}`)
  return [`/${command}`, ...lines].join('\n')
}

/** The message for ``answers``, or ``null`` when nothing is answered (a bare ``/onboard`` would reopen the form). */
export function onboardMessage(answers: OnboardAnswers): string | null {
  const message = formMessage('onboard', [
    ['Call me', answers.name],
    ['Work', answers.work],
    ['Reply in', answers.language],
    ['Replies', answers.replies],
    ['Always/never', answers.rules],
  ])
  return message === '/onboard' ? null : message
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
