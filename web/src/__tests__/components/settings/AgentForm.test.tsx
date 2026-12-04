/**
 * AgentForm — focused tests for the tool picker, the server-prefixed tool
 * filter, and the frontmatter the form reads and writes.
 *
 * The existing form already has broad coverage of identity / model /
 * tools / skills via integration.
 */
import { describe, it, expect, afterEach, mock } from 'bun:test'
import { render, screen, cleanup, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { AgentForm } from '@/components/settings/AgentForm'
import {
  buildFrontmatter,
  splitFrontmatter,
  combine,
  type AgentFrontmatter,
} from '@/components/settings/frontmatter'
import { parseFormState } from '@/components/settings/AgentForm/utils'

// ── Module mocks ─────────────────────────────────────────────────────────────

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

// Single source of truth for the registry + MCP servers fixture across the
// test file. Tests can mutate the inner arrays freely; the mocked hooks
// always return live references.
const registryFixture: {
  tools: { name: string; description: string; lead?: boolean; member?: boolean }[]
  skills: { name: string; description: string }[]
  providers: string[]
  models: { id: string; provider: string; model: string; vision: boolean; thinking_levels?: string[] }[]
} = {
  tools: [
    { name: 'shell', description: 'Run a shell command', lead: true, member: true },
    { name: 'read', description: 'Read a file', lead: true, member: true },
    { name: 'todo', description: 'Track tasks', lead: false, member: true },
    { name: 'generate_image', description: 'Make an image', lead: true, member: false },
    { name: 'skill', description: 'Load skill instructions' },
    { name: 'todo_manage', description: 'Manage tasks' },
    { name: 'schedule_task', description: 'Schedule reminders' },
    { name: 'note', description: 'Record notes' },
    { name: 'plan', description: 'Write the session plan' },
    { name: 'submit_plan', description: 'Submit the plan for review' },
    // These should be hidden from the Tools picker — they belong to MCP
    // servers and are granted via the MCP picker.
    { name: 'context7_resolve_library_id', description: 'C7 resolve' },
    { name: 'context7_get_library_docs', description: 'C7 docs' },
  ],
  skills: [{ name: 'self-healing', description: 'Repair the agent config' }],
  providers: ['openai'],
  models: [
    { id: 'openai:gpt-5.4', provider: 'openai', model: 'gpt-5.4', vision: false, thinking_levels: [] },
  ],
}

const mcpFixture = {
  servers: [
    {
      name: 'context7',
      transport: 'http' as const,
      enabled: true,
      state: 'ready' as const,
      error: null,
      tool_names: ['resolve_library_id', 'get_library_docs'],
      started_at: null,
      config: null,
    },
    {
      name: 'filesystem',
      transport: 'stdio' as const,
      enabled: true,
      state: 'error' as const,
      error: 'spawn failed',
      tool_names: [],
      started_at: null,
      config: null,
    },
  ],
}

mock.module('@/queries', () => ({
  useRegistryQuery: () => ({
    data: registryFixture,
    isLoading: false,
    isError: false,
    error: null,
  }),
  useCodeAgentQuery: () => ({
    data: {
      config: {
        tools: ['skill', 'todo_manage', 'schedule_task', 'note', 'shell', 'read', 'write'],
      },
    },
    isLoading: false,
    isError: false,
    error: null,
  }),
  useMcpServersQuery: () => ({
    data: mcpFixture,
    isLoading: false,
    isError: false,
    error: null,
  }),
}))

afterEach(cleanup)

// ── frontmatter round-trip ───────────────────────────────────────────────────

describe('frontmatter — round trip', () => {
  // Every configured MCP server reaches the agent through the `mcp` tool, so
  // an agent file's own `mcp:` list selects nothing. The form no longer
  // reads it or writes it back.
  it('does not carry a retired mcp list into the file it writes', () => {
    const raw = `---
name: code
role: lead
model: openai:gpt-5.4
tools:
  - read
mcp:
  - context7
---

You are code.`
    const { fm, body, error } = parseFormState(raw)
    expect(error).toBeNull()
    expect(fm.tools).toEqual(['read'])
    const written = combine(fm, body)
    expect(written).not.toContain('mcp')
    expect(written).not.toContain('context7')
    expect(written).toContain('tools:\n  - read')
  })

  it('writes the name of a non-code profile and no role', () => {
    const fm: AgentFrontmatter = {
      name: 'explorer',
      description: 'Explores code',
      model: 'openai:gpt-4o',
    }
    const yaml = buildFrontmatter(fm)
    expect(yaml).toContain('name: explorer')
    expect(yaml).not.toContain('role')
  })

  it('parses an old profile that still carries role, and drops it on write', () => {
    const raw = `---
name: researcher
role: member
description: Research agent
---

Prompt body`
    const { fm, body } = parseFormState(raw)
    expect(fm.name).toBe('researcher')
    expect('role' in fm).toBe(false)
    expect(body).toBe('Prompt body')
    expect(combine(fm, body)).not.toContain('role')
  })

  it('survives a combine → split round-trip', () => {
    const raw = combine(
      {
        name: 'code',
        model: 'openai:gpt-5.4',
        tools: ['read'],
      },
      'You are code.',
    )
    const { fm: fmText, body } = splitFrontmatter(raw)
    expect(fmText).toContain('tools:')
    expect(fmText).toContain('- read')
    expect(body.trim()).toBe('You are code.')
  })
})

// ── AgentForm — picker rendering & tool filtering ───────────────────────────

const SAMPLE_RAW = `---
name: code
role: lead
model: openai:gpt-5.4
tools:
  - shell
  - read
mcp:
  - context7
---

You are code.
`

function renderForm(initial = SAMPLE_RAW) {
  // Mocks are typed loosely; the real callbacks are typed via the AgentForm
  // prop signature so this is purely a spy.
  const onChange = mock(() => {})
  const onModeChange = mock(() => {})
  render(
    <AgentForm
      initial={initial}
      onChange={onChange}
      mode="form"
      onModeChange={onModeChange}
    />,
  )
  return { onChange, onModeChange }
}

/**
 * Locate the ``Field`` wrapper for a given label. The form renders each
 * field as ``<div class="flex flex-col gap-1.5"><span>Label</span> ...</div>``
 * — the parent of the label span is the field root.
 */
function fieldFor(label: string): HTMLElement {
  const span = screen.getByText(label, { selector: 'span' })
  const root = span.parentElement
  if (!root) throw new Error(`No field root for label ${label}`)
  return root as HTMLElement
}

/** The MultiSelect trigger inside a given field. */
function comboboxIn(label: string): HTMLElement {
  const field = within(fieldFor(label))
  return field.queryByRole('combobox') ?? field.getByRole('button')
}

describe('AgentForm — Capabilities card', () => {
  it('hides MCP server-prefixed entries from the Tools picker', async () => {
    const user = userEvent.setup()
    renderForm()

    await user.click(comboboxIn('Tools'))
    // After opening, the search input is focused. Type a query that would
    // otherwise match the context7_* entries.
    const search = screen.getByLabelText('Search options')
    await user.type(search, 'context7_')

    // The list shows the empty state and the count only includes selectable
    // non-MCP, non-implicit tools.
    expect(screen.queryByText('context7_resolve_library_id')).toBeNull()
    expect(screen.queryByText('context7_get_library_docs')).toBeNull()
    // shell, read and generate_image; todo is every lead's already.
    expect(screen.getByText('0/3')).toBeTruthy()
  })

  it('groups the model and thinking fields in one "Model and thinking" section', () => {
    renderForm()
    expect(screen.getByText('Model and thinking')).toBeTruthy()
    expect(comboboxIn('Model')).toBeTruthy()
    expect(comboboxIn('Thinking level')).toBeTruthy()
  })

  it('lists models under their provider heading, short id first, with the full id as title', async () => {
    const user = userEvent.setup()
    renderForm()

    await user.clear(comboboxIn('Model'))
    const options = screen.getAllByRole('option')
    const gpt = options.find((o) => o.getAttribute('title') === 'openai:gpt-5.4')
    expect(gpt?.textContent).toBe('gpt-5.4')
    const headings = screen.getAllByRole('presentation').filter((node) => node.tagName === 'LI')
    expect(headings.map((h) => h.textContent)).toContain('openai')
  })

  it('shows the raw file as an "Agent file source" textarea in source mode', () => {
    render(<AgentForm initial={SAMPLE_RAW} onChange={() => {}} mode="raw" onModeChange={() => {}} />)
    const source = screen.getByLabelText('Agent file source') as HTMLTextAreaElement
    expect(source.tagName).toBe('TEXTAREA')
    expect(source.value).toContain('name:')
    expect(screen.queryByLabelText('Raw')).toBeNull()
  })

  it('does not render an MCP server picker', () => {
    renderForm()

    expect(screen.queryByText('MCP servers', { selector: 'span' })).toBeNull()
  })

  it('shows built-in tools separately from extra tool overrides', () => {
    renderForm(SAMPLE_RAW)

    const toolsField = fieldFor('Tools')
    const builtInBox = within(toolsField).getByText('Built-in tools').parentElement
    if (!builtInBox) throw new Error('missing built-in tools box')
    expect(within(builtInBox).getByText('write')).toBeTruthy()
    expect(within(builtInBox).getByText('skill')).toBeTruthy()
    expect(within(builtInBox).getByText('todo_manage')).toBeTruthy()
    expect(within(builtInBox).queryByText('shell')).toBeNull()
    expect(within(builtInBox).queryByText('read')).toBeNull()
    expect(screen.getByText(/2 extra selected/i)).toBeTruthy()
  })

  it('groups selected extra tools in a labelled selection list', () => {
    renderForm(SAMPLE_RAW)

    const selected = screen.getByLabelText('Selected tools')
    expect(within(selected).getByText('shell')).toBeTruthy()
    expect(within(selected).getByText('read')).toBeTruthy()
    expect(within(selected).getByRole('button', { name: 'Remove shell' })).toBeTruthy()
  })

  it('does not offer implicit lead-only or skill tools in the extra picker', async () => {
    const user = userEvent.setup()
    renderForm(SAMPLE_RAW)

    await user.click(comboboxIn('Tools'))
    const listbox = screen.getByRole('listbox')
    expect(within(listbox).queryByText('skill')).toBeNull()
    expect(within(listbox).queryByText('todo_manage')).toBeNull()
    expect(within(listbox).queryByText('schedule_task')).toBeNull()
    expect(within(listbox).queryByText('note')).toBeNull()
    expect(within(listbox).queryByText('plan')).toBeNull()
    expect(within(listbox).queryByText('submit_plan')).toBeNull()
  })

  it('treats the code profile as additive over built-in defaults', () => {
    renderForm(`---
name: code
role: lead
model: openai:gpt-5.4
---
`)

    expect(screen.getByText('Built-in OpenAgentd profile')).toBeTruthy()
    expect(screen.queryByText(/Extra prompt/)).toBeNull()
    expect(screen.getByText(/Built-in tools are always included/i)).toBeTruthy()
  })

  it('shows only default and none when the selected model has no thinking metadata', async () => {
    const user = userEvent.setup()
    renderForm()

    await user.click(comboboxIn('Thinking level'))

    expect(screen.getAllByText('Default').length).toBeGreaterThan(0)
    expect(screen.getByText('None')).toBeTruthy()
    expect(screen.queryByText('Low')).toBeNull()
    expect(screen.queryByText('Medium')).toBeNull()
    expect(screen.queryByText('High')).toBeNull()
  })

  it('uses per-model thinking levels when the selected model provides them', async () => {
    const user = userEvent.setup()
    const originalModels = [...registryFixture.models]
    registryFixture.models.splice(0, registryFixture.models.length, {
      id: 'openai:gpt-5.4',
      provider: 'openai',
      model: 'gpt-5.4',
      vision: false,
      thinking_levels: ['none', 'low', 'medium', 'high', 'xhigh'] as string[],
    })

    try {
      renderForm()
      await user.click(comboboxIn('Thinking level'))

      expect(screen.getAllByText('Default').length).toBeGreaterThan(0)
      expect(screen.getByText('None')).toBeTruthy()
      expect(screen.getByText('Low')).toBeTruthy()
      expect(screen.getByText('Medium')).toBeTruthy()
      expect(screen.getByText('High')).toBeTruthy()
      expect(screen.getByText('Xhigh')).toBeTruthy()
    } finally {
      registryFixture.models.splice(0, registryFixture.models.length, ...originalModels)
    }
  })

  it('resets thinking level to default when switching from a model supporting xhigh to one that does not', async () => {
    const user = userEvent.setup()
    const originalModels = [...registryFixture.models]
    registryFixture.models.splice(0, registryFixture.models.length,
      {
        id: 'anthropic:claude-3-7-sonnet',
        provider: 'anthropic',
        model: 'claude-3-7-sonnet',
        vision: false,
        thinking_levels: ['none', 'low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'openai:gpt-4o',
        provider: 'openai',
        model: 'gpt-4o',
        vision: false,
        thinking_levels: [],
      }
    )

    try {
      const initialYaml = `---
name: coder
role: lead
model: anthropic:claude-3-7-sonnet
thinking_level: xhigh
---
System prompt here
`
      const { onChange } = renderForm(initialYaml)
      onChange.mockClear()

      const modelInput = comboboxIn('Model')
      await user.click(modelInput)
      await user.clear(modelInput)
      await user.type(modelInput, 'openai:gpt-4o')

      // Rows show the short model id with the full id in their title; once a
      // query is typed each row also carries its provider as a chip.
      const option = await waitFor(() => {
        const found = screen.getAllByRole('option').find((o) => o.getAttribute('title') === 'openai:gpt-4o')
        if (!found) throw new Error('option openai:gpt-4o not listed')
        return found
      })
      expect(option.textContent).toContain('gpt-4o')
      expect(within(option).getByText('openai').closest('[data-slot="chip"]')).toBeTruthy()
      await user.click(option)

      const lastCall = onChange.mock.calls.at(-1)
      expect(lastCall).toBeDefined()
      const nextRaw = lastCall![0] as string
      expect(nextRaw).toContain('model: openai:gpt-4o')
      expect(nextRaw).not.toContain('thinking_level: xhigh')
    } finally {
      registryFixture.models.splice(0, registryFixture.models.length, ...originalModels)
    }
  })

  it('renders member profile with explicit tools and without lead-only built-in tools', () => {
    const memberRaw = `---
name: explorer
role: member
model: openai:gpt-5.4
tools:
  - read
---

You are explorer. Inspect the codebase thoroughly.
`
    render(
      <AgentForm
        initial={memberRaw}
        agentName="explorer"
        effectiveTools={['read']}
        onChange={() => {}}
        mode="form"
        onModeChange={() => {}}
      />
    )

    expect(screen.queryByText('Built-in OpenAgentd profile')).toBeNull()
    expect(screen.queryByText('Built-in tools')).toBeNull()
    // shell, read and todo: the registry marks which tools a member can list.
    expect(screen.getByText(/1 selected of 3 available/i)).toBeTruthy()

    const promptArea = screen.getByLabelText('System prompt') as HTMLTextAreaElement
    expect(promptArea.value.trim()).toBe('You are explorer. Inspect the codebase thoroughly.')
  })

  it('allows viewing and editing the system prompt in form mode', async () => {
    const user = userEvent.setup()
    const memberRaw = `---
name: explorer
role: member
model: openai:gpt-5.4
tools:
  - read
---

Initial prompt
`
    const onChange = mock(() => {})
    render(
      <AgentForm
        initial={memberRaw}
        agentName="explorer"
        onChange={onChange}
        mode="form"
        onModeChange={() => {}}
      />
    )

    const promptArea = screen.getByLabelText('System prompt') as HTMLTextAreaElement
    expect(promptArea.value.trim()).toBe('Initial prompt')

    await user.clear(promptArea)
    await user.type(promptArea, 'Updated custom prompt')

    const lastCall = onChange.mock.calls.at(-1)
    expect(lastCall).toBeDefined()
    const nextRaw = lastCall![0] as string
    expect(nextRaw).toContain('Updated custom prompt')
  })

  it('provides button to load default prompt for lead code agent when prompt is empty', async () => {
    const user = userEvent.setup()
    const codeRaw = `---
name: code
role: lead
model: openai:gpt-5.4
---
`
    const onChange = mock(() => {})
    render(
      <AgentForm
        initial={codeRaw}
        agentName="code"
        defaultPrompt="You are OpenAgentd built-in coding agent."
        onChange={onChange}
        mode="form"
        onModeChange={() => {}}
      />
    )

    expect(screen.getByText(/Using built-in system prompt/i)).toBeTruthy()
    const loadBtn = screen.getByRole('button', { name: 'Load default prompt' })
    await user.click(loadBtn)

    const lastCall = onChange.mock.calls.at(-1)
    expect(lastCall).toBeDefined()
    const nextRaw = lastCall![0] as string
    expect(nextRaw).toContain('You are OpenAgentd built-in coding agent.')
  })
})
