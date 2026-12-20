/**
 * The hosted model's calls. Not in the `api/client` barrel: only the screens
 * that offer it import this, so it stays out of the startup bundle.
 */
import { apiBaseUrl } from '../base-url'
import { parseDetailOrThrow } from './_shared'

/** The user read that the hosted model runs online (``accepted``), or takes that back. */
export async function setHostedNotice(providerId: string, accepted: boolean): Promise<{ provider: string; accepted: boolean }> {
  const res = await fetch(`${apiBaseUrl()}/settings/providers/${encodeURIComponent(providerId)}/hosted-notice`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accepted }),
  })
  if (!res.ok) await parseDetailOrThrow(res, `PUT /settings/providers/${providerId}/hosted-notice`)
  return res.json()
}
