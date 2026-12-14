/**
 * TelemetryView — the overlay body. Drives the real query hooks and API
 * client against MSW so filters are asserted on the requests the view makes,
 * not on hook arguments.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { setupServer } from '@/__tests__/msw'
import type { ObservabilitySummary, SpanDetail, TraceListItem } from '@/api/client'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { TelemetryView } from '@/components/Telemetry/TelemetryView'
import { useTelemetryStore } from '@/stores/useTelemetryStore'

const API = 'http://localhost/api/observability'
const server = setupServer()
let originalFetch: typeof fetch | undefined
let summaryRequests: URLSearchParams[] = []
let traceRequests: URLSearchParams[] = []

function summaryFixture(overrides: Partial<ObservabilitySummary> = {}): ObservabilitySummary {
  return {
    window_start: '2026-05-21T00:00:00Z',
    window_end: '2026-05-27T12:00:00Z',
    sample_ratio: 1,
    totals: {
      turns: 6,
      llm_calls: 9,
      tool_calls: 14,
      input_tokens: 42_000,
      output_tokens: 3_100,
      cached_tokens: 21_000,
      cache_write_tokens: 0,
      cache_percent: 50,
      estimated_cost_usd: 0.4213,
      errors: 1,
    },
    latency_ms: { turn_p50: 8200, turn_p95: 31_000, llm_p50: 2100, llm_p95: 6400, ttft_p50: 850, ttft_p95: 3200 },
    output_tps: { p50: 62.4, p5: 21 },
    daily_turns: [
      { day: '2026-05-22', turns: 2, errors: 0, estimated_cost_usd: 0.12 },
      { day: '2026-05-26', turns: 4, errors: 1, estimated_cost_usd: 0.3013 },
    ],
    by_model: [
      { provider: 'openai', model: 'gpt-5', provider_model: 'openai:gpt-5', calls: 7, input_tokens: 40_000, output_tokens: 3000, cached_tokens: 20_000, cache_write_tokens: 0, cache_percent: 50, estimated_cost_usd: 0.4, p95_ms: 6000, ttft_p50_ms: 1400, output_tps_p50: 48 },
      { provider: 'openai', model: 'gpt-5-mini', provider_model: 'openai:gpt-5-mini', calls: 2, input_tokens: 2000, output_tokens: 100, cached_tokens: 1000, cache_write_tokens: 0, cache_percent: 50, estimated_cost_usd: 0.0213, p95_ms: 900 },
    ],
    cache_by_step: [],
    by_tool: Array.from({ length: 10 }, (_, i) => ({ tool: `tool_${i}`, calls: 20 - i, errors: i === 0 ? 2 : 0, p95_ms: 100 + i })),
    by_workspace: [
      { workspace: '/w/site', turns: 4, errors: 1, input_tokens: 30_000, output_tokens: 2000, estimated_cost_usd: 0.3 },
      { workspace: '/w/api', turns: 1, errors: 0, input_tokens: 10_000, output_tokens: 1000, estimated_cost_usd: 0.1 },
      { workspace: null, turns: 1, errors: 0, input_tokens: 2000, output_tokens: 100, estimated_cost_usd: 0.0213 },
    ],
    facets: { workspaces: ['/w/site', '/w/api'], models: ['openai:gpt-5'] },
    by_session: [
      sessionRow({ session_id: 'sess-1', title: 'Fix login redirect', workspace: '/w/site', turns: 4, errors: 1, cache_percent: 52, estimated_cost_usd: 0.3 }),
      sessionRow({ session_id: 'sess-2', title: null, deleted: true, workspace: '/w/api', turns: 2, estimated_cost_usd: 0.1213 }),
    ],
    ...overrides,
  }
}

function sessionRow(overrides: Partial<NonNullable<ObservabilitySummary['by_session']>[number]>): NonNullable<ObservabilitySummary['by_session']>[number] {
  return {
    session_id: 'sess-x',
    workspace: null,
    model: 'openai:gpt-5',
    agent_name: 'lead',
    turns: 1,
    errors: 0,
    input_tokens: 1000,
    output_tokens: 100,
    cached_tokens: 500,
    cache_percent: 50,
    estimated_cost_usd: 0.01,
    last_active_ms: Date.now() - 2 * 3_600_000,
    title: 'Untitled',
    parent_session_id: null,
    deleted: false,
    ...overrides,
  }
}

const EMPTY_TOTALS = { ...summaryFixture().totals, turns: 0, llm_calls: 0, tool_calls: 0, estimated_cost_usd: 0 }

function turn(overrides: Partial<TraceListItem> = {}): TraceListItem {
  return {
    trace_id: 'trace-1',
    span_id: 'span-1',
    run_id: 'run-1',
    session_id: 'sess-1',
    agent_name: 'lead',
    workspace: '/w/site',
    provider: 'openai',
    model: 'gpt-5',
    provider_model: 'openai:gpt-5',
    start_ms: Date.now() - 60_000,
    end_ms: Date.now() - 50_000,
    duration_ms: 10_000,
    input_tokens: 12_000,
    output_tokens: 800,
    cached_tokens: 6000,
    estimated_cost_usd: 0.08,
    llm_calls: 2,
    tool_calls: 3,
    error: false,
    ...overrides,
  }
}

const TRACE_SPANS: SpanDetail[] = [
  {
    span_id: 'run',
    parent_span_id: null,
    trace_id: 'trace-1',
    name: 'agent_run lead',
    kind: 'INTERNAL',
    start_ms: 1_700_000_000_000,
    end_ms: 1_700_000_010_000,
    duration_ms: 10_000,
    status: 'OK',
    attributes: {
      'gen_ai.agent.name': 'lead',
      'gen_ai.provider.name': 'openai',
      'gen_ai.request.model': 'gpt-5',
      'gen_ai.conversation.id': 'sess-1',
      'openagentd.workspace': '/w/site',
    },
  },
  {
    span_id: 'chat-1',
    parent_span_id: 'run',
    trace_id: 'trace-1',
    name: 'chat gpt-5',
    kind: 'CLIENT',
    start_ms: 1_700_000_000_100,
    end_ms: 1_700_000_004_000,
    duration_ms: 3900,
    status: 'OK',
    attributes: { 'gen_ai.usage.input_tokens': 12_000, 'gen_ai.usage.output_tokens': 800, 'gen_ai.usage.estimated_cost_usd': 0.08 },
  },
]

function useHandlers({
  summary = () => summaryFixture(),
  turns = [turn(), turn({ trace_id: 'trace-2', span_id: 'span-2', error: true, workspace: '/w/api' })],
  trace = TRACE_SPANS as SpanDetail[] | null,
}: {
  summary?: (params: URLSearchParams) => ObservabilitySummary
  turns?: TraceListItem[]
  trace?: SpanDetail[] | null
} = {}) {
  server.use(
    http.get(`${API}/summary`, ({ request }) => {
      const params = new URL(request.url).searchParams
      summaryRequests.push(params)
      return HttpResponse.json(summary(params))
    }),
    http.get(`${API}/traces`, ({ request }) => {
      const params = new URL(request.url).searchParams
      traceRequests.push(params)
      return HttpResponse.json({ traces: turns, limit: 25, offset: 0, total: turns.length, has_next: false })
    }),
    http.get(`${API}/traces/:id`, ({ params }) =>
      trace ? HttpResponse.json({ trace_id: params.id, spans: trace }) : new HttpResponse(null, { status: 404 }),
    ),
  )
}

function renderView(props: Parameters<typeof TelemetryView>[0] = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <TelemetryView {...props} />
    </QueryClientProvider>,
  )
}

/** The breakdowns show one at a time behind a switch. */
async function showBreakdown(name: 'Workspaces' | 'Sessions' | 'Models' | 'Tools') {
  fireEvent.click(within(await screen.findByRole('radiogroup', { name: 'Breakdown' })).getByRole('radio', { name }))
}

beforeEach(() => {
  server.listen({ onUnhandledFrame: 'error' })
  originalFetch = globalThis.fetch
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string' && input.startsWith('/')) {
      return originalFetch?.(`http://localhost${input}`, init) ?? Promise.reject(new Error('fetch unavailable'))
    }
    return originalFetch?.(input, init) ?? Promise.reject(new Error('fetch unavailable'))
  }) as typeof fetch
  summaryRequests = []
  traceRequests = []
  useTelemetryStore.setState({ days: 7, workspace: null, model: null, session: null, errorsOnly: false, traceId: null, spanId: null })
})

afterEach(() => {
  cleanup()
  server.resetHandlers()
  if (originalFetch) globalThis.fetch = originalFetch
  originalFetch = undefined
  server.close()
  localStorage.removeItem('oa.telemetry.v1')
})

describe('TelemetryView overview', () => {
  it('shows spend, the breakdowns, and recent turns', async () => {
    useHandlers()
    renderView()

    const overview = await screen.findByLabelText('Overview')
    const labels = Array.from(overview.querySelectorAll('dt')).map((dt) => dt.textContent)
    expect(labels).toEqual(['Turns', 'Turn duration', 'Time to first token', 'Output speed', 'Tokens', 'Cache hit'])
    const spend = screen.getByRole('region', { name: 'Spend' })
    expect(within(spend).getByText('$0.42')).toBeTruthy()
    expect(within(spend).getByText(/ per turn$/)).toBeTruthy()
    expect(within(overview).getByText(/^1 failed · /)).toBeTruthy()
    // The chart is titled by what it plots, with its peak spelled out
    expect(screen.getByText('Spend per day', { selector: 'span' })).toBeTruthy()
    expect(screen.getByText(/Busiest day:/)).toBeTruthy()
    expect(screen.getAllByText('Workspaces').length).toBeGreaterThan(0)
    expect(screen.getByText('Unknown workspace')).toBeTruthy()
    expect(screen.queryByText('Not recorded')).toBeNull()
    expect(screen.getByText('Turns from before workspaces were tracked, or from deleted sessions')).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Models' })).toBeTruthy()

    // Recent turns: a table row and a phone card per turn (both are in the DOM)
    expect(await screen.findAllByRole('button', { name: /^Open turn from/ })).toHaveLength(4)
    const table = screen.getByRole('table')
    expect(within(table).getAllByRole('button', { name: /^Open turn from/ })).toHaveLength(2)
    expect(within(table).getAllByRole('button', { name: /failed$/ })).toHaveLength(1)
    const cards = screen.getByRole('list', { name: 'Recent turns' })
    expect(within(cards).getAllByRole('button', { name: /^Open turn from/ })).toHaveLength(2)
    expect(screen.getByText('Showing 2 of 2 turns')).toBeTruthy()
  })

  it('titles each breakdown with column headers', async () => {
    useHandlers()
    renderView()
    await screen.findByLabelText('Overview')

    const card = (title: string) => screen.getByText(title, { selector: 'span.sr-only' }).closest('div[class*="rounded-surface"]') as HTMLElement
    const headers = (title: string) =>
      Array.from(card(title).querySelectorAll('[aria-hidden="true"].hidden > span')).map((node) => node.textContent)

    expect(headers('Workspaces')).toEqual(['Workspace', 'Turns', 'Failed', 'Spend', ''])
    await showBreakdown('Sessions')
    expect(headers('Sessions')).toEqual(['Session', 'Turns', 'Failed', 'From cache', 'Spend', ''])
    await showBreakdown('Models')
    expect(headers('Models')).toEqual(['Model', 'Calls', 'TTFT p50', 'tok/s', 'From cache', 'Spend', ''])
    await showBreakdown('Tools')
    expect(headers('Tools')).toEqual(['Tool', 'Calls', 'p95', 'Errors'])
  })

  it('lists recent turns with a When column, tokens in / out, the model as provider:model, and a status chip', async () => {
    useHandlers()
    renderView()

    const table = await screen.findByRole('table')
    const headers = within(table).getAllByRole('columnheader').map((th) => th.textContent)
    expect(headers).toEqual(['When', 'Workspace', 'Model', 'Duration', 'Tokens in / out', 'Cost', 'Status', 'Open'])

    const [ok, failed] = within(table).getAllByRole('row').slice(1)
    // The date, then how long ago
    expect(within(ok).getByText(/^\d+s ago$|^\d+m ago$/)).toBeTruthy()
    expect(within(ok).getByText('12K / 800')).toBeTruthy()
    // provider:model in mono, as everywhere, with the full id as the tooltip
    const model = ok.querySelector('[data-model-name]') as HTMLElement
    expect(model.className).toContain('font-mono')
    expect(model.textContent).toBe('openai:gpt-5')
    expect(within(ok).getByText('Done').closest('[data-slot="chip"]')?.getAttribute('data-tone')).toBe('neutral')
    expect(within(failed).getByText('Failed').closest('[data-slot="chip"]')?.getAttribute('data-tone')).toBe('error')
  })

  it('shows time to first token and output speed, overall and per model', async () => {
    useHandlers()
    renderView()

    const overview = await screen.findByLabelText('Overview')
    // Each tile: label, the "p50" key before the number, the unit after it, then a detail line
    const tile = (label: string) => within(overview).getByText(label).closest('div') as HTMLElement
    const ttft = tile('Time to first token')
    expect(within(ttft).getByText('p50')).toBeTruthy()
    expect(within(ttft).getByText('850')).toBeTruthy()
    expect(within(ttft).getByText('ms')).toBeTruthy()
    expect(within(ttft).getByText('p95')).toBeTruthy()
    expect(within(ttft).getByText('3.2 s')).toBeTruthy()

    const speed = tile('Output speed')
    expect(within(speed).getByText('p50')).toBeTruthy()
    expect(within(speed).getByText('62')).toBeTruthy()
    expect(within(speed).getByText('tok/s')).toBeTruthy()
    // The slow tail in words: "p5" beside "p95" read as a typo.
    expect(within(speed).getByText('slowest 5%')).toBeTruthy()
    expect(within(speed).getByText('21 tok/s')).toBeTruthy()

    const duration = tile('Turn duration')
    expect(within(duration).getByText('8.2')).toBeTruthy()
    expect(within(duration).getByText('s')).toBeTruthy()
    expect(within(duration).getByText('31.0 s')).toBeTruthy()

    // Per model: TTFT p50 and tok/s are table columns
    await showBreakdown('Models')
    const gpt = screen.getByRole('button', { name: /show only turns on this model/ }).closest('[data-breakdown-row]') as HTMLElement
    const mini = screen.getByText('gpt-5-mini').closest('div') as HTMLElement
    expect(gpt.textContent).toContain('TTFT p50 1.4 s')
    expect(gpt.textContent).toContain('tok/s 48')
    // Not measured for this model: a dash, not an empty cell.
    expect(mini.textContent).toContain('TTFT p50 -')
    expect(mini.textContent).toContain('tok/s -')
    expect(within(mini).queryByText(/tok\/s [1-9]/)).toBeNull()
  })

  it('clicking a workspace narrows every request and hides the redundant card', async () => {
    useHandlers()
    const user = userEvent.setup()
    renderView()

    const rows = await screen.findAllByRole('button', { name: /show only this workspace/ })
    // The unrecorded bucket is not a filter target.
    expect(rows).toHaveLength(2)
    await user.click(rows.find((row) => row.textContent?.includes('/w/site'))!)

    expect(useTelemetryStore.getState().workspace).toBe('/w/site')
    await waitFor(() => expect(summaryRequests.at(-1)?.get('workspace')).toBe('/w/site'))
    await waitFor(() => expect(traceRequests.at(-1)?.get('workspace')).toBe('/w/site'))
    await waitFor(() => expect(screen.queryByText('Workspaces')).toBeNull())
    expect(screen.queryByRole('columnheader', { name: 'Workspace' })).toBeNull()
  })

  it('folds worktrees under their repository, totalled with it, and filters by either', async () => {
    const ws = (workspace: string | null, cost: number, more: { repository?: string | null; removed?: boolean } = {}) => (
      { workspace, turns: 2, errors: 0, input_tokens: 100, output_tokens: 10, estimated_cost_usd: cost, repository: null, removed: false, ...more }
    )
    useHandlers({
      summary: () => summaryFixture({
        by_workspace: [
          ws('/w/api', 0.5),
          ws('/code/app', 0.2),
          ws('/wt/app-1/fix-login', 0.3, { repository: '/code/app' }),
          ws('/wt/app-1/old-try', 0.1, { repository: '/code/app', removed: true }),
          ws('/a/overta', 0.05),
          ws('/b/overta', 0.04),
        ],
      }),
    })
    const user = userEvent.setup()
    renderView()

    const names = async () => (await screen.findAllByRole('button', { name: /show only this/ })).map((row) => row.textContent)
    expect(await names()).toEqual([
      expect.stringContaining('app'),
      expect.stringContaining('api'),
      // Two folders with one name are told apart by their parent folder.
      expect.stringContaining('a/overta'),
      expect.stringContaining('b/overta'),
    ])
    const repo = screen.getByRole('button', { name: /show only this repository and its worktrees/ })
    expect(repo.closest('[data-breakdown-row]')?.textContent).toContain('Spend $0.60')

    await user.click(screen.getByRole('button', { name: 'Show 2 worktrees and folders of app' }))
    expect((await names()).slice(0, 3)).toEqual([
      expect.stringContaining('app'),
      expect.stringContaining('fix-login'),
      expect.stringContaining('old-tryremoved'),
    ])

    await user.click(screen.getByRole('button', { name: /^fix-login/ }))
    expect(useTelemetryStore.getState().workspace).toBe('/wt/app-1/fix-login')
    useTelemetryStore.setState({ workspace: null })
    await user.click(await screen.findByRole('button', { name: /show only this repository and its worktrees/ }))
    await waitFor(() => expect(summaryRequests.at(-1)?.get('workspace')).toBe('/code/app'))
  })

  it('previews eight workspaces and expands to all', async () => {
    useHandlers({
      summary: () => summaryFixture({
        by_workspace: Array.from({ length: 10 }, (_, i) => ({ workspace: `/w/p${i}`, turns: 1, errors: 0, input_tokens: 1, output_tokens: 1, estimated_cost_usd: 1 - i / 20 })),
      }),
    })
    const user = userEvent.setup()
    renderView()
    await screen.findByText('p0')
    expect(screen.queryByText('p9')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Show all 10 workspaces' }))
    expect(screen.getByText('p9')).toBeTruthy()
  })

  it('lists worktrees one step in under their repository in the workspace filter', async () => {
    useHandlers({
      summary: () => summaryFixture({ facets: { workspaces: ['/wt/app-1/fix', '/w/site', '/code/app'], models: [], repositories: { '/wt/app-1/fix': '/code/app' } } }),
    })
    const user = userEvent.setup()
    renderView()
    await user.click(await screen.findByRole('button', { name: 'Workspace' }))
    const options = await screen.findAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['All workspaces', 'site', 'app', 'fix'])
    expect(options[3].className).toContain('pl-6')
  })

  it('model rows filter only when the backend can filter by that model', async () => {
    useHandlers()
    const user = userEvent.setup()
    renderView()
    await showBreakdown('Models')

    const modelRows = await screen.findAllByRole('button', { name: /show only turns on this model/ })
    expect(modelRows).toHaveLength(1)
    await user.click(modelRows[0])
    await waitFor(() => expect(summaryRequests.at(-1)?.get('model')).toBe('openai:gpt-5'))
  })

  it('changing the range refetches that window; 24h drops the daily chart', async () => {
    useHandlers()
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('list', { name: 'Spend per day' })
    expect(screen.getByText('Range')).toBeTruthy()

    await user.click(screen.getByRole('radio', { name: '30d' }))
    await waitFor(() => expect(summaryRequests.at(-1)?.get('days')).toBe('30'))

    await user.click(screen.getByRole('radio', { name: '24h' }))
    // The 24-hour window is already loaded for the spend tile's last-24-hours line.
    await waitFor(() => expect(useTelemetryStore.getState().days).toBe(1))
    expect(summaryRequests.some((p) => p.get('days') === '1')).toBe(true)
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Spend per day' })).toBeNull())
    expect(screen.getByText('Daily activity shows for 7 days or more.')).toBeTruthy()
  })

  it('"Failed only" asks the backend for failed turns', async () => {
    useHandlers()
    const user = userEvent.setup()
    renderView()

    // A toggle button in the filter bar; recent turns has no switch of its own
    const failedOnly = await screen.findByRole('button', { name: 'Failed only' })
    expect(failedOnly.getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('switch')).toBeNull()
    await user.click(failedOnly)
    expect(failedOnly.getAttribute('aria-pressed')).toBe('true')
    expect(useTelemetryStore.getState().errorsOnly).toBe(true)
    await waitFor(() => expect(traceRequests.at(-1)?.get('status')).toBe('error'))
    expect(summaryRequests.every((p) => !p.has('status'))).toBe(true)

    // Pressing it again lists every turn
    await user.click(failedOnly)
    expect(failedOnly.getAttribute('aria-pressed')).toBe('false')
    expect(useTelemetryStore.getState().errorsOnly).toBe(false)
    expect(within(screen.getByRole('table')).getAllByRole('button', { name: /^Open turn from/ })).toHaveLength(2)
  })

  it('the failed count in the Turns tile filters to failed turns', async () => {
    useHandlers()
    const user = userEvent.setup()
    renderView()

    await user.click(await screen.findByRole('button', { name: /^1 failed · / }))
    expect(useTelemetryStore.getState().errorsOnly).toBe(true)
    // Once filtered it is plain text again, not a second toggle.
    await waitFor(() => expect(screen.queryByRole('button', { name: /^1 failed · / })).toBeNull())
  })

  it('says why a one-row Workspaces or Sessions card is hidden', async () => {
    useHandlers({
      summary: () => summaryFixture({
        by_workspace: [{ workspace: '/w/site', turns: 6, errors: 1, input_tokens: 30_000, output_tokens: 2000, estimated_cost_usd: 0.3 }],
        by_session: [sessionRow({ session_id: 'sess-1', title: 'Fix login redirect', workspace: '/w/site' })],
      }),
    })
    renderView()

    expect(await screen.findByText('All turns are in one workspace (site). All turns are in one session (Fix login redirect).')).toBeTruthy()
    expect(screen.queryByText('Workspaces')).toBeNull()
  })

  it('names the workspace and model pickers by what they filter', async () => {
    useHandlers()
    const user = userEvent.setup()
    renderView()

    const workspace = await screen.findByRole('button', { name: 'Workspace' })
    expect(workspace.textContent).toBe('Workspace:All')
    const model = screen.getByRole('button', { name: 'Model' })
    expect(model.textContent).toBe('Model:All')

    await user.click(workspace)
    await user.click(await screen.findByRole('option', { name: 'site' }))
    expect(useTelemetryStore.getState().workspace).toBe('/w/site')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Workspace' }).textContent).toBe('Workspace:site'))
  })

  it('previews eight tools and expands to all', async () => {
    useHandlers()
    const user = userEvent.setup()
    renderView()

    await showBreakdown('Tools')
    await screen.findByText('tool_0')
    expect(screen.queryByText('tool_9')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Show all 10 tools' }))
    expect(screen.getByText('tool_9')).toBeTruthy()
  })

  it('hides pickers and the workspace card on backends without filters', async () => {
    useHandlers({ summary: () => summaryFixture({ facets: undefined, by_workspace: undefined }) })
    renderView()

    await screen.findByText('Models')
    expect(screen.queryByLabelText('Workspace')).toBeNull()
    expect(screen.queryByLabelText('Model')).toBeNull()
    expect(screen.queryByText('Workspaces')).toBeNull()
  })

  it('asks to update the server only once the server has answered without filters', async () => {
    useHandlers({ summary: () => summaryFixture({ facets: undefined, by_workspace: undefined }) })
    renderView()

    // Still loading: nothing is known about the server yet.
    expect(screen.queryByText('Update the server to filter by workspace or model.')).toBeNull()
    await screen.findByText('Models')
    expect(screen.getByText('Update the server to filter by workspace or model.')).toBeTruthy()
  })

  it('explains an empty window', async () => {
    useHandlers({ summary: () => summaryFixture({ totals: EMPTY_TOTALS, by_workspace: [], by_session: [], by_model: [], by_tool: [] }), turns: [] })
    renderView()
    expect(await screen.findByText('No usage yet')).toBeTruthy()
    expect(screen.queryByText('No telemetry yet')).toBeNull()
  })

  it('says so when the usage cannot be loaded, and retries', async () => {
    let calls = 0
    server.use(
      http.get(`${API}/summary`, () => {
        calls += 1
        return calls === 1 ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(summaryFixture())
      }),
      http.get(`${API}/traces`, () => HttpResponse.json({ traces: [], limit: 25, offset: 0, total: 0, has_next: false })),
    )
    const user = userEvent.setup()
    renderView()

    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't load usage. Check the server connection, then try again.")
    expect(screen.queryByText("Couldn't load telemetry")).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByLabelText('Overview')).toBeTruthy()
  })

  it('offers to clear filters that match nothing', async () => {
    useTelemetryStore.setState({ workspace: '/w/site' })
    useHandlers({
      summary: (params) => (params.has('workspace') ? summaryFixture({ totals: EMPTY_TOTALS }) : summaryFixture()),
      turns: [],
    })
    const user = userEvent.setup()
    renderView()

    await screen.findByText('No turns match these filters')
    const clear = screen.getAllByRole('button', { name: 'Clear filters' })
    await user.click(clear.at(-1)!)
    expect(useTelemetryStore.getState().workspace).toBeNull()
    await screen.findAllByText('Workspaces')
  })
})

describe('TelemetryView sessions', () => {
  it('lists sessions by spend and narrows everything to the chosen one', async () => {
    useHandlers({
      summary: (params) => (params.get('session') === 'sess-1'
        ? summaryFixture({ by_session: [sessionRow({ session_id: 'sess-1', title: 'Fix login redirect', workspace: '/w/site', turns: 4, estimated_cost_usd: 0.3 })] })
        : summaryFixture()),
    })
    const onOpenSession = mock(() => {})
    const user = userEvent.setup()
    renderView({ onOpenSession: onOpenSession as (sessionId: string) => void })
    await showBreakdown('Sessions')

    const rows = await screen.findAllByRole('button', { name: /show only this session/ })
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('Fix login redirect'),
      expect.stringContaining('Deleted session'),
    ])
    // Sessions are a table too: turns, failed, from cache, spend
    expect(rows[0].closest('[data-breakdown-row]')?.textContent).toContain('From cache 52%')

    await user.click(rows[0])
    expect(useTelemetryStore.getState().session).toBe('sess-1')
    await waitFor(() => expect(summaryRequests.at(-1)?.get('session')).toBe('sess-1'))
    await waitFor(() => expect(traceRequests.at(-1)?.get('session')).toBe('sess-1'))

    // The per-session view: a heading, no workspace or session breakdowns.
    expect(await screen.findByRole('heading', { name: 'Fix login redirect' })).toBeTruthy()
    expect(screen.queryByText('Sessions')).toBeNull()
    expect(screen.queryByText('Workspaces')).toBeNull()
    expect(screen.queryByRole('columnheader', { name: 'Workspace' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Open session' }))
    expect(onOpenSession).toHaveBeenCalledWith('sess-1')

    await user.click(screen.getByRole('button', { name: 'Remove session filter' }))
    expect(useTelemetryStore.getState().session).toBeNull()
    await screen.findAllByText('Sessions')
  })

  it('folds agent sessions under the session that started them, ranked and totalled with it', async () => {
    useHandlers({
      summary: () => summaryFixture({
        by_session: [
          sessionRow({ session_id: 'sess-3', title: 'Write docs', estimated_cost_usd: 0.25, with_agents: { turns: 1, errors: 0, agent_count: 0, cache_percent: 50, estimated_cost_usd: 0.25 } }),
          sessionRow({ session_id: 'sess-1', title: 'Fix login redirect', turns: 2, estimated_cost_usd: 0.2, with_agents: { turns: 5, errors: 1, agent_count: 2, cache_percent: 40, estimated_cost_usd: 0.5 } }),
          sessionRow({ session_id: 'sess-1-explorer', title: null, lead_session_id: 'sess-1', parent_session_id: 'sess-1', agent_name: 'explorer', estimated_cost_usd: 0.2 }),
          sessionRow({ session_id: 'sess-1-grep', title: 'Grep the logs', lead_session_id: 'sess-1', parent_session_id: 'sess-1-explorer', estimated_cost_usd: 0.1 }),
        ],
      }),
    })
    const user = userEvent.setup()
    renderView()
    await showBreakdown('Sessions')

    const names = () => screen.getAllByRole('button', { name: /show only this session/ }).map((row) => row.textContent)
    await waitFor(() => expect(names()).toEqual([expect.stringContaining('Fix login redirect'), expect.stringContaining('Write docs')]))
    expect(screen.getByText('Sorted by spend · agents included · select to filter')).toBeTruthy()
    // The lead's numbers include its agents, and its bar is two-toned: its own share, then its agents'.
    const lead = screen.getByRole('button', { name: /^Fix login redirect/ }).closest('[data-breakdown-row]') as HTMLElement
    expect(lead.textContent).toContain('Turns 5')
    expect(lead.textContent).toContain('Spend $0.50')
    expect(lead.querySelector('[title^="Share of total spend"]')?.children).toHaveLength(2)

    const chip = screen.getByRole('button', { name: 'Show 2 agents of Fix login redirect' })
    expect(chip.getAttribute('aria-expanded')).toBe('false')
    await user.click(chip)
    expect(names()).toEqual([
      expect.stringContaining('Fix login redirect'),
      expect.stringContaining('explorer sub-agent'),
      expect.stringContaining('Grep the logs'),
      expect.stringContaining('Write docs'),
    ])
    const depth = (name: RegExp) => (screen.getByRole('button', { name }).closest('[data-breakdown-row]') as HTMLElement).style.paddingLeft
    expect(depth(/^explorer sub-agent/)).toBe('1.875rem')
    expect(depth(/^Grep the logs/)).toBe('3rem')

    await user.click(screen.getByRole('button', { name: 'Fold 2 agents of Fix login redirect' }))
    expect(names()).toHaveLength(2)
  })

  it('keeps a lead unfolded once the view narrows to it, even after it was unfolded by hand', async () => {
    const rows = [
      sessionRow({ session_id: 'sess-1', title: 'Fix login redirect', with_agents: { turns: 2, errors: 0, agent_count: 1, cache_percent: 50, estimated_cost_usd: 0.4 } }),
      sessionRow({ session_id: 'sess-1-explorer', title: 'Map the API', lead_session_id: 'sess-1', parent_session_id: 'sess-1' }),
      sessionRow({ session_id: 'sess-3', title: 'Write docs' }),
    ]
    useHandlers({ summary: (params) => summaryFixture({ by_session: params.get('session') ? rows.slice(0, 2) : rows }) })
    const user = userEvent.setup()
    renderView()
    await showBreakdown('Sessions')

    await user.click(await screen.findByRole('button', { name: 'Show 1 agent of Fix login redirect' }))
    await user.click(screen.getByRole('button', { name: /^Fix login redirect/ }))
    await screen.findByRole('heading', { name: 'Fix login redirect' })
    expect((await screen.findByRole('button', { name: 'Fold 1 agent of Fix login redirect' })).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: /^Map the API/ })).toBeTruthy()
  })

  it('heads agents whose lead had no turns in the range with that lead', async () => {
    useHandlers({
      summary: () => summaryFixture({
        by_session: [
          sessionRow({ session_id: 'sess-old', title: 'Last week’s plan', turns: 0, estimated_cost_usd: 0, cached_tokens: 0, input_tokens: 0, with_agents: { turns: 1, errors: 0, agent_count: 1, cache_percent: 50, estimated_cost_usd: 0.3 } }),
          sessionRow({ session_id: 'sess-agent', title: 'Late agent', lead_session_id: 'sess-old', parent_session_id: 'sess-old', estimated_cost_usd: 0.3 }),
          sessionRow({ session_id: 'sess-3', title: 'Write docs', estimated_cost_usd: 0.1 }),
        ],
      }),
    })
    renderView()
    await showBreakdown('Sessions')

    const lead = (await screen.findByRole('button', { name: /^Last week’s plan/ })).closest('[data-breakdown-row]') as HTMLElement
    expect(lead.textContent).toContain('agents only in this range')
    expect(lead.textContent).toContain('Spend $0.30')
  })

  it('counts a session’s sub-agents in its view and says which agent ran each turn', async () => {
    useTelemetryStore.setState({ session: 'sess-1' })
    useHandlers({
      summary: () => summaryFixture({
        by_session: [
          sessionRow({ session_id: 'sess-1', title: 'Fix login redirect', estimated_cost_usd: 0.3 }),
          sessionRow({ session_id: 'sess-1-explorer', title: null, parent_session_id: 'sess-1', agent_name: 'explorer', estimated_cost_usd: 0.1 }),
        ],
      }),
      turns: [turn(), turn({ trace_id: 'trace-2', span_id: 'span-2', session_id: 'sess-1-explorer', agent_name: 'explorer' })],
    })
    const user = userEvent.setup()
    renderView()

    expect(await screen.findByRole('heading', { name: 'Fix login redirect' })).toBeTruthy()
    expect(screen.getByText('Totals include 1 sub-agent session.')).toBeTruthy()
    // The session itself is listed for comparison, not as a shortcut to itself.
    const shortcuts = screen.getAllByRole('button', { name: /show only this session/ })
    expect(shortcuts.map((row) => row.textContent)).toEqual([expect.stringContaining('explorer sub-agent')])
    // ...and is marked as the current one.
    const current = document.querySelector('[aria-current="true"]')
    expect(current?.textContent).toContain('Fix login redirect')
    expect(await screen.findByRole('columnheader', { name: 'Agent' })).toBeTruthy()
    expect(screen.getByRole('cell', { name: 'explorer' })).toBeTruthy()

    await user.click(shortcuts[0])
    expect(useTelemetryStore.getState().session).toBe('sess-1-explorer')
  })

  it('offers no way into a deleted session', async () => {
    useTelemetryStore.setState({ session: 'sess-2' })
    useHandlers({ summary: () => summaryFixture({ by_session: [sessionRow({ session_id: 'sess-2', title: null, deleted: true })] }) })
    renderView({ onOpenSession: () => {} })

    expect(await screen.findByRole('heading', { name: 'Deleted session' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open session' })).toBeNull()
  })

  it('does not offer to open a session it has no row for (no turns in range, or already purged)', async () => {
    useTelemetryStore.setState({ session: 'sess-unknown-0001' })
    useHandlers({ summary: () => summaryFixture({ by_session: [] }) })
    renderView({ onOpenSession: () => {} })

    expect(await screen.findByRole('heading', { name: /^Session / })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open session' })).toBeNull()
  })
})

describe('TelemetryView trace', () => {
  it('makes the daily chart one tab stop whose days are reachable with the arrow keys', async () => {
    useHandlers()
    renderView()

    const chart = await screen.findByRole('list', { name: 'Spend per day' })
    const days = within(chart).getAllByRole('listitem')
    expect(days.filter((day) => day.tabIndex === 0)).toHaveLength(1)
    const last = days[days.length - 1]
    expect(last.tabIndex).toBe(0)

    last.focus()
    fireEvent.keyDown(chart, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(days[days.length - 2])
    expect(days[days.length - 2].tabIndex).toBe(0)
    fireEvent.keyDown(chart, { key: 'Home' })
    expect(document.activeElement).toBe(days[0])
    fireEvent.keyDown(chart, { key: 'End' })
    expect(document.activeElement).toBe(last)
  })

  it('keeps recent turns as table rows, each opened by a real button in its first cell', async () => {
    useHandlers()
    renderView()

    const table = await screen.findByRole('table')
    const [open] = within(table).getAllByRole('button', { name: /^Open turn from/ })
    expect(open.tagName).toBe('BUTTON')
    expect(open.closest('td')).not.toBeNull()
    expect(document.querySelector('tr[role="button"]')).toBeNull()
    // The phone cards are real buttons too, in a list that is not the table
    const card = within(screen.getByRole('list', { name: 'Recent turns' })).getAllByRole('button', { name: /^Open turn from/ })[0]
    expect(card.closest('table')).toBeNull()
  })

  it('opens a turn with its facts and a way back to the session', async () => {
    useHandlers()
    const onOpenSession = mock(() => {})
    const user = userEvent.setup()
    renderView({ onOpenSession: onOpenSession as (sessionId: string) => void })

    const [first] = await screen.findAllByRole('button', { name: /^Open turn from/ })
    await user.click(first)
    expect(useTelemetryStore.getState().traceId).toBe('trace-1')

    const facts = await screen.findByLabelText('Turn summary')
    const labels = Array.from(facts.querySelectorAll('dt')).map((dt) => dt.textContent)
    expect(labels).toEqual(['Started', 'Workspace', 'Model', 'Duration', 'Tokens in / out', 'Spend (est.)', 'Status'])
    expect(within(facts).getByText('site')).toBeTruthy()
    const model = facts.querySelector('[data-model-name]')
    expect(model?.className).toContain('font-mono')
    expect(model?.textContent).toBe('openai:gpt-5')
    expect(within(facts).getByText('Done').closest('[data-slot="chip"]')?.getAttribute('data-tone')).toBe('neutral')
    expect(within(facts).queryByText('Completed')).toBeNull()
    expect(within(facts).getByText('12K / 800')).toBeTruthy()
    expect(within(facts).getByText('$0.08')).toBeTruthy()
    expect(screen.getByText(/^2 spans · trace duration/)).toBeTruthy()

    // Header line: the agent and when; the trace id is one click to copy
    expect(screen.getByText('lead', { selector: 'span.font-mono' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy trace ID' }).closest('[data-trace-id]')?.textContent).toBe('trace trace-1')

    await user.click(screen.getByRole('button', { name: 'Open session' }))
    expect(onOpenSession).toHaveBeenCalledWith('sess-1')
  })

  it('keeps the selected span in the store and shows its detail beside the trace', async () => {
    useHandlers()
    const user = userEvent.setup()
    useTelemetryStore.setState({ traceId: 'trace-1' })
    renderView()

    await screen.findByLabelText('Turn summary')
    expect(screen.queryByRole('complementary', { name: 'Span detail' })).toBeNull()

    await user.click(screen.getByRole('button', { name: /^chat gpt-5/ }))
    expect(useTelemetryStore.getState().spanId).toBe('chat-1')
    const detail = await screen.findByRole('complementary', { name: 'Span detail' })
    expect(within(detail).getByRole('heading', { name: 'chat gpt-5' })).toBeTruthy()
    // "Starts at" is measured from the start of the trace
    expect(within(detail).getByText('+0.10 s')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^chat gpt-5/ }).getAttribute('aria-pressed')).toBe('true')

    await user.click(within(detail).getByRole('button', { name: 'Close span detail' }))
    expect(useTelemetryStore.getState().spanId).toBeNull()
    expect(screen.queryByRole('complementary', { name: 'Span detail' })).toBeNull()
  })

  it('drops the selected span when the store steps back', async () => {
    useHandlers()
    useTelemetryStore.setState({ traceId: 'trace-1', spanId: 'chat-1' })
    renderView()

    expect(await screen.findByRole('complementary', { name: 'Span detail' })).toBeTruthy()
    act(() => { useTelemetryStore.getState().stepBack() })
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Span detail' })).toBeNull())
    expect(useTelemetryStore.getState().traceId).toBe('trace-1')
  })

  it('says so when the trace is gone', async () => {
    useHandlers({ trace: null })
    useTelemetryStore.setState({ traceId: 'expired' })
    renderView()
    expect(await screen.findByText('Trace not found')).toBeTruthy()
    expect(screen.getByText("It isn't in the last 7 days. It may be older, or already removed by Settings → Sessions.")).toBeTruthy()
  })

  it('offers to search the last 90 days for a trace that is not in the range', async () => {
    useHandlers({ trace: null })
    useTelemetryStore.setState({ traceId: 'expired' })
    const user = userEvent.setup()
    renderView()

    await user.click(await screen.findByRole('button', { name: 'Search the last 90 days' }))
    expect(useTelemetryStore.getState().days).toBe(90)
    // Nothing wider to offer once the longest range was searched
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Search the last 90 days' })).toBeNull())
    expect(await screen.findByText('Trace not found')).toBeTruthy()
    expect(screen.getByText('It may have been removed by Settings → Sessions.')).toBeTruthy()
  })

  it('says so when a turn cannot be loaded, and retries', async () => {
    let calls = 0
    useHandlers()
    server.use(
      http.get(`${API}/traces/:id`, ({ params }) => {
        calls += 1
        return calls === 1 ? new HttpResponse(null, { status: 500 }) : HttpResponse.json({ trace_id: params.id, spans: TRACE_SPANS })
      }),
    )
    useTelemetryStore.setState({ traceId: 'trace-1' })
    const user = userEvent.setup()
    renderView()

    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't load this turn.")
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByLabelText('Turn summary')).toBeTruthy()
  })
})

describe('TelemetryView as the Usage tab', () => {
  it('folds the per-day bars and the last 24 hours into the spend tile', async () => {
    useHandlers({
      summary: (params) => (params.get('days') === '1'
        ? summaryFixture({ totals: { ...summaryFixture().totals, estimated_cost_usd: 0.137 } })
        : summaryFixture()),
    })
    renderView()

    const spend = await screen.findByRole('region', { name: 'Spend' })
    expect(within(spend).getByText('Spend (est.), 7 days')).toBeTruthy()
    expect(within(spend).getByText('$0.42')).toBeTruthy()
    expect(await within(spend).findByText('$0.14 in the last 24 hours')).toBeTruthy()
    expect(within(spend).getByRole('list', { name: 'Spend per day' })).toBeTruthy()
    const labels = Array.from(screen.getByLabelText('Overview').querySelectorAll('dt')).map((dt) => dt.textContent)
    expect(labels).toEqual(['Turns', 'Turn duration', 'Time to first token', 'Output speed', 'Tokens', 'Cache hit'])
  })

  it('shows one breakdown at a time behind a switch', async () => {
    useHandlers()
    const user = userEvent.setup()
    renderView()

    const breakdown = await screen.findByRole('radiogroup', { name: 'Breakdown' })
    expect(within(breakdown).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['Workspaces', 'Sessions', 'Models', 'Tools'])
    expect(screen.getAllByRole('button', { name: /show only this workspace/ })).toHaveLength(2)
    expect(screen.queryByText('tool_0')).toBeNull()

    await user.click(within(breakdown).getByRole('radio', { name: 'Tools' }))
    expect(screen.getByText('tool_0')).toBeTruthy()
    expect(screen.queryAllByRole('button', { name: /show only this workspace/ })).toHaveLength(0)
    expect(screen.getByText('tool_0').closest('[data-breakdown]')?.className).toContain('oa-fade-in-fast')
  })

  it('labels its cards in sentence case, never in caps', async () => {
    useHandlers()
    const { container } = renderView()
    await screen.findByLabelText('Overview')
    expect(container.querySelector('.label-caps')).toBeNull()
  })
})
