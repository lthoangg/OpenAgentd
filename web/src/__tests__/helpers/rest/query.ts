/**
 * Query-client plumbing shared by the hook tests under `__tests__/queries/`
 * and `__tests__/lib/`. Each test still picks its client's options.
 */
import { createElement, type ReactNode } from 'react'
import { renderHook } from '@testing-library/react'
import { QueryClient, type QueryClientConfig } from '@tanstack/react-query'
import { QueryClientProvider } from '@tanstack/react-query'

/** A client that does not retry queries (most hook tests want one answer). */
export function noRetryClient(config: QueryClientConfig = {}): QueryClient {
  return new QueryClient({ ...config, defaultOptions: { ...config.defaultOptions, queries: { retry: false, ...config.defaultOptions?.queries } } })
}

/** `renderHook`'s `wrapper` for `client`. */
export function queryWrapper(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children)
}

/** `hook`'s result, rendered with a fresh client that retries neither queries nor mutations. */
export function renderQueryHook<T>(hook: () => T) {
  return renderHook(hook, { wrapper: queryWrapper(noRetryClient({ defaultOptions: { mutations: { retry: false } } })) }).result
}

/** A `fetch` that never answers, so a test sees only cached or placeholder data. */
export const pendingFetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch

/** A JSON response with status 200 (or `status`). */
export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}
