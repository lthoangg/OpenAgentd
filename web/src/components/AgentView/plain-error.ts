/**
 * An error as a person reads it: one plain sentence that says what failed,
 * one that says what to do, and the full text for Details. The server's
 * sentence is read, not only its code: after a reload the stored error is its
 * text alone.
 *
 * Words the server wrote for a person stay. A service's own text (a status
 * line, JSON, an identifier) goes to Details, and the title then says only
 * what the app knows.
 */
import type { ContentBlock } from '@/api/types'
import { failureSentence } from '@/lib/failure-toast'
import { messageProviderId, providerErrorDetails } from './provider-status'

export interface PlainError {
  /** What failed, without a full stop: "The provider rejected this key". */
  title: string
  /** What to do about it, when there is something to do. */
  body: string | null
  /** The full text, when the two lines above leave any of it out. */
  details: string | null
  /** The button that fixes it in Settings → Model providers; null when nothing there does. */
  fix: 'Fix key' | 'Sign in again' | 'Open model providers' | null
  /** The provider that button opens; null opens the list. */
  provider: string | null
}

type Words = Pick<PlainError, 'title' | 'body'> & { fix?: PlainError['fix'] }

/** Said by the card itself, once. */
const KEPT_RE = /\s*Your messages and the files changed so far are kept\.?\s*$/
const AUTH_RE = / rejected the request — authentication failed \(HTTP \d{3}\)/
const REJECTED_RE = /^\S+ rejected the request \(HTTP \d{3}\)(?:: (.+?))?\.?$/s
const DECLINED_RE = /^\S+ declined to continue(?:: (.+?))?\. Sending the same request/s
const QUOTA_RE = /^The configured LLM provider (?:is rate-limited|quota is exhausted)/
const UNREACHED_RE = /^Could not reach the LLM provider/
/** Providers reached with an account, not a key. */
const ACCOUNT_PROVIDERS = new Set(['codex', 'copilot', 'grok'])

const sentence = (text: string) => `${text[0].toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? '' : '.'}`

function wordsOf(message: string): Words {
  if (AUTH_RE.test(message)) {
    return ACCOUNT_PROVIDERS.has(messageProviderId(message) ?? '')
      ? { title: 'The provider rejected this sign-in', body: 'Sign in again, or switch to another model.', fix: 'Sign in again' }
      : { title: 'The provider rejected this key', body: 'Fix the key, or switch to another model.', fix: 'Fix key' }
  }
  const rejected = REJECTED_RE.exec(message)
  if (rejected) {
    // The service's reason, without the type it puts in front ("invalid_request_error: …").
    const reason = failureSentence(rejected[1]?.replace(/^[a-z_]+: /, ''))
    return { title: 'The provider rejected this request', body: reason ? sentence(reason) : 'Retry, or switch to another model.' }
  }
  const declined = DECLINED_RE.exec(message)
  if (declined) {
    const reason = failureSentence(declined[1])
    return { title: 'The model declined to continue', body: `${reason ? `${sentence(reason)} ` : ''}Rephrase the request, or switch to another model.` }
  }
  if (QUOTA_RE.test(message)) {
    const resets = /Reset in ([^,]+),/.exec(message)?.[1]
    return { title: "The provider's limit is reached", body: `${resets ? `It resets in ${resets}. ` : ''}Switch to another model to keep working.` }
  }
  if (UNREACHED_RE.test(message)) {
    return { title: "Can't reach the provider", body: 'Check your network, then retry.' }
  }
  const plain = failureSentence(message)
  if (!plain) return { title: 'The agent stopped because of an error', body: null }
  const [, first, rest] = /^(.+?[.!?])\s+(\S.*)$/s.exec(plain) ?? [null, plain, null]
  return {
    title: first.replace(/ \(HTTP \d{3}\)/, '').replace(/\.$/, ''),
    body: rest,
    fix: plain.includes('Settings → Model providers') ? 'Open model providers' : null,
  }
}

export function plainError(message: string, extra?: ContentBlock['extra']): PlainError {
  const words = wordsOf(message.replace(KEPT_RE, '').trim())
  const { title, body } = words
  const fix = words.fix ?? (extra?.code === 'provider_auth_failed' ? 'Fix key' : null)
  const details = providerErrorDetails({ title: typeof extra?.title === 'string' ? extra.title : undefined, message, extra })
  const said = [title, body].filter(Boolean).join('. ')
  return {
    title,
    body,
    details: details.replace(/\.$/, '') === said.replace(/\.$/, '') ? null : details,
    fix,
    provider: fix === null ? null : messageProviderId(message),
  }
}
