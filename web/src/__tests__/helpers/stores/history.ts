/**
 * Builders for the agent store's history wire shapes, shared by the store and
 * hook suites. Pure: no mocks and no store import, so any test can use them.
 */

/**
 * One `GET /sessions/{id}/history` page: the lead "lead-sess" with no title,
 * no timestamps, no sub-sessions and no messages, no members, and no more
 * pages. `lead` adds or replaces lead fields (`messages`, `revert`, `model`,
 * …); `page` adds or replaces page fields (`members`, `has_more`, …).
 */
export function historyPage(lead: Record<string, unknown> = {}, page: Record<string, unknown> = {}) {
  return {
    lead: {
      id: "lead-sess",
      agent_name: "lead",
      title: null,
      created_at: null,
      updated_at: null,
      sub_sessions: [],
      messages: [],
      ...lead,
    },
    members: [],
    has_more: false,
    next_cursor: null,
    ...page,
  }
}
