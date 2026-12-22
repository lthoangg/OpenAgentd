/**
 * What a provider check's failure says, so Test and Save tell the same
 * story: the provider refused the key itself, or it could not be reached
 * (the stored key may be fine — saving is never blocked), or its own
 * reason. The server names the kind (`reason_kind`); the generic message
 * stays only for a check that never answered at all.
 */
import type { ProviderModelsResponse } from '@/api/client'
import type { CheckResult } from './hostedCheck'

export function listedCheckFailure(listed: ProviderModelsResponse, label: string): CheckResult {
  if (listed.reason_kind === 'key_rejected') {
    return { ok: false, title: 'Key rejected', message: `${label} did not accept this key. Check it and try again.` }
  }
  if (listed.reason_kind === 'unreachable') {
    return { ok: false, title: 'Unreachable', message: `Couldn't reach ${label}. Try again in a moment.` }
  }
  const reason = listed.reason?.trim()
  return {
    ok: false,
    title: 'Unreachable',
    message: reason ? `${label}: ${reason}` : `${label} did not answer. Check the key or the address.`,
  }
}
