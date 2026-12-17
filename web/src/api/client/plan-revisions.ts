/**
 * Earlier revisions of a session plan, for "Changes since rev X". The server
 * keeps every revision of the current plan from the releases that store them
 * on; a plan saved before that lists only later ones, and an older server
 * has no such route (404 reads as "nothing kept").
 */

import { apiBaseUrl } from '../base-url'
import { parseDetailOrThrow } from './_shared'
import type { SessionPlanRevisionsResponse } from '../types'

function revisionsUrl(sessionId: string, revision?: number): string {
  const base = `${apiBaseUrl()}/agent/sessions/${encodeURIComponent(sessionId)}/plan/revisions`
  return revision === undefined ? base : `${base}/${revision}`
}

export async function listPlanRevisions(sessionId: string): Promise<SessionPlanRevisionsResponse> {
  const res = await fetch(revisionsUrl(sessionId))
  if (res.status === 404) return { current: null, revisions: [] }
  if (!res.ok) await parseDetailOrThrow(res, 'listPlanRevisions')
  return res.json()
}

/** The text of one revision, or `null` when it was not kept. */
export async function getPlanRevision(sessionId: string, revision: number): Promise<string | null> {
  const res = await fetch(revisionsUrl(sessionId, revision))
  if (res.status === 404) return null
  if (!res.ok) await parseDetailOrThrow(res, 'getPlanRevision')
  const body: { content: string } = await res.json()
  return body.content
}
