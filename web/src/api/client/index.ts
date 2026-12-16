/**
 * OpenAgentd API client — barrel re-exporting every domain group.
 *
 * Split from a single 1.2k-line client.ts; consumers keep importing
 * named symbols from '@/api/client'.
 */

export * from './_shared'
export * from './agent'
export * from './workspace-files'
export * from './approvals'
export * from './observability'
export * from './misc'
export * from './plugin-ui'
export * from './keybindings'
export * from './agents'
export * from './scheduler'
export * from './mcp'
export * from './settings'
export * from './web-search'
export * from './memory'
export * from './agent-profiles'
export * from './tool-results'
export * from './session-seen'
export * from './plan-revisions'
export * from './waiting'
