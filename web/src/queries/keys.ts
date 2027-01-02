import type { SessionSort } from '@/api/types'

export const queryKeys = {
  health: () => ['health'] as const,
  cloud: {
    status: () => ['cloud', 'status'] as const,
    devices: () => ['cloud', 'devices'] as const,
    pending: () => ['cloud', 'pending'] as const,
  },
  phoneCloud: {
    status: () => ['phone-cloud', 'status'] as const,
    devices: () => ['phone-cloud', 'devices'] as const,
    pending: () => ['phone-cloud', 'pending'] as const,
  },
  backendStatus: () => ['app-backend-status'] as const,
  agents: () => ['agents'] as const,
  /** Under ``agents``: a `config_changed` for `agents` (settings.yaml) refetches it. */
  agentSettings: () => ['agents', 'settings'] as const,
  /** One workspace's agent profiles, plus (without one) every list, as a prefix. */
  plugins: () => ['plugins'] as const,
  /** Under ``plugins``, so whatever refreshes the plugin list refreshes this too. */
  pluginContributions: () => ['plugins', 'contributions'] as const,
  pluginSettings: (name: string) => ['plugins', 'settings', name] as const,
  /** Under ``plugins`` too: a plugin installed or removed changes what it marks installed. */
  pluginMarketplace: () => ['plugins', 'marketplace'] as const,
  serverUpdate: () => ['server-update'] as const,
  serverName: () => ['server-name'] as const,
  keybindings: () => ['keybindings'] as const,
  /** Under ``plugins``: a plugin reload refreshes its themes too. */
  themes: () => ['plugins', 'themes'] as const,
  agentRegistry: (workspace?: string | null) => workspace ? ['agents', 'registry', workspace] as const : ['agents', 'registry'] as const,
  session: {
    // NOTE: there is no separate agent-status key: agent status is projected
    // from the shared ``agentRegistry`` entry, so one request serves both.
    sessions: {
      all: () => ['session', 'sessions'] as const,
      infinite: () => ['session', 'sessions', 'infinite'] as const,
      /** Running or waiting sessions across every workspace (one page). */
      active: () => ['session', 'sessions', 'active'] as const,
      /** The newest chats across every workspace, without agent sessions (one page). */
      chats: () => ['session', 'sessions', 'chats'] as const,
      search: (query: string) => ['session', 'sessions', 'search', query] as const,
      /**
       * One workspace's list. The sort joins the key only when it is not the
       * default, so a prefix match on the bare key reaches every order.
       */
      workspace: (workspace: string, sort: SessionSort = 'created') =>
        sort === 'created'
          ? ['session', 'sessions', 'workspace', workspace] as const
          : ['session', 'sessions', 'workspace', workspace, sort] as const,
      /** One list across several checkouts: a repository and its worktrees. */
      checkouts: (paths: readonly string[], sort: SessionSort = 'created') =>
        sort === 'created'
          ? ['session', 'sessions', 'checkouts', paths] as const
          : ['session', 'sessions', 'checkouts', paths, sort] as const,
      checkoutsAll: () => ['session', 'sessions', 'checkouts'] as const,
      /** Every unpinned session across workspaces (the flat sidebar views). */
      everywhere: (sort: SessionSort) => ['session', 'sessions', 'everywhere', sort] as const,
      /** Every pinned session (one page). */
      pinned: () => ['session', 'sessions', 'pinned'] as const,
      /** The agents one session started with `team`, oldest first (one page). */
      agents: (leadId: string) => ['session', 'sessions', 'agents', leadId] as const,
      /** One automation's runs in one workspace, newest first. */
      runs: (workspace: string, name: string) => ['session', 'sessions', 'runs', workspace, name] as const,
      /** Whether any chat exists at all (one row): the new chat's starters. */
      /** One workspace's sessions for the palette's Switch Workspace/Session…, pinned included. */
      palette: (workspace: string) => ['session', 'sessions', 'palette', workspace] as const,
      list: (offset: number, limit: number) =>
        ['session', 'sessions', 'list', offset, limit] as const,
      detail: (id: string) => ['session', 'sessions', id] as const,
    },
    /** The sessions it handed work to (`listTeam`). */
    team: (sessionId: string) => ['session', 'team', sessionId] as const,
    /** What a finished turn still waits for; `waitingAll` is the prefix of every session's. */
    waiting: (sessionId: string) => ['session', 'waiting', sessionId] as const,
    waitingAll: () => ['session', 'waiting'] as const,
  },
  // Workspace panel data — keyed by the absolute workspace path
  // (a single project may be shared across multiple sessions/tabs, so the
  // cache is keyed by path rather than session id). The reducer enqueues
  // ``coding_workspace`` invalidations on every file-mutating tool_end and
  // after /undo + /redo so the panel reflects disk state in real time.
  coding: {
    tree: () => ['coding-workspace-tree'] as const,
    all: (workspace: string) => ['coding-workspace', workspace] as const,
    files: (workspace: string) =>
      ['coding-workspace-files', workspace] as const,
    /** A file the listing leaves out, as it was when the listing was read at ``listingAt``. */
    fileStat: (workspace: string, path: string, listingAt: number) =>
      ['coding-workspace-file-stat', workspace, path, listingAt] as const,
    /** Changed paths with status and counts (the Changes list, tree badges). */
    changes: (workspace: string) =>
      ['coding-workspace-changes', workspace] as const,
    /** Prefix of every per-file diff body in ``workspace``. */
    diff: (workspace: string) =>
      ['coding-workspace-diff', workspace] as const,
    fileDiff: (workspace: string, path: string) =>
      ['coding-workspace-diff', workspace, path] as const,
    status: (workspace: string) =>
      ['coding-workspace-status', workspace] as const,
    history: (workspace: string, limit: number) =>
      ['coding-workspace-history', workspace, limit] as const,
    commitDiff: (workspace: string, sha: string) =>
      ['coding-workspace-commit-diff', workspace, sha] as const,
  },
  agentFiles: {
    all: () => ['agentFiles'] as const,
    registry: () => ['agentFiles', 'registry'] as const,
  },
  skillFiles: {
    all: () => ['skillFiles'] as const,
    list: () => ['skillFiles', 'list'] as const,
    detail: (name: string) => ['skillFiles', 'detail', name] as const,
  },
  commands: {
    list: (workspace?: string | null) => ['commands', 'list', workspace ?? null] as const,
  },
  snippets: {
    list: (workspace: string) => ['snippets', 'list', workspace] as const,
  },
  observability: {
    summary: (days: number, filters: { workspace?: string | null; model?: string | null; session?: string | null } = {}) =>
      ['observability', 'summary', days, filters.workspace ?? null, filters.model ?? null, filters.session ?? null] as const,
    traces: (days: number, limit: number, offset: number) =>
      ['observability', 'traces', days, limit, offset] as const,
    infiniteTraces: (
      days: number,
      limit: number,
      filters: { workspace?: string | null; model?: string | null; session?: string | null } = {},
      errorsOnly = false,
    ) => [
      'observability', 'traces', 'infinite', days, limit,
      filters.workspace ?? null, filters.model ?? null, filters.session ?? null, errorsOnly,
    ] as const,
    trace: (traceId: string) => ['observability', 'trace', traceId] as const,
  },
  scheduler: {
    all: () => ['scheduler'] as const,
    list: () => ['scheduler', 'list'] as const,
  },
  plan: (sessionId: string) => ['plan', sessionId] as const,
  /** The kept revisions while the plan is at ``current``: a new revision is a new list. */
  planRevisions: (sessionId: string, current: number) => ['plan-revisions', sessionId, current] as const,
  /** One revision's text, which never changes once written. */
  planRevision: (sessionId: string, revision: number) => ['plan-revision', sessionId, revision] as const,
  /** A session's newest goal (``session_goal`` events write it in place). */
  goal: (sessionId: string) => ['goal', sessionId] as const,
  /** Every session's goal: the prefix a resync refetches. */
  goals: () => ['goal'] as const,
  /** `/btw` side questions of a session (list and count share the prefix). */
  sideQuestions: {
    all: (sessionId: string) => ['side-questions', sessionId] as const,
    list: (sessionId: string) => ['side-questions', sessionId, 'list'] as const,
    count: (sessionId: string) => ['side-questions', sessionId, 'count'] as const,
  },
  mcp: {
    all: () => ['mcp'] as const,
    list: () => ['mcp', 'list'] as const,
    /** The list with a workspace's project servers (under `list`, so its invalidations cover it). */
    workspaceList: (workspace: string) => ['mcp', 'list', 'workspace', workspace] as const,
    detail: (name: string) => ['mcp', 'detail', name] as const,
    /** The ready-made connector list (under `mcp`, so adding one refreshes it). */
    gallery: () => ['mcp', 'gallery'] as const,
  },
  settings: {
    summarization: () => ['settings', 'summarization'] as const,
    titleGeneration: () => ['settings', 'titleGeneration'] as const,
    goals: () => ['settings', 'goals'] as const,
    questions: () => ['settings', 'questions'] as const,
    telemetry: () => ['settings', 'telemetry'] as const,
    usageCount: () => ['settings', 'usage-count'] as const,
    lsp: () => ['settings', 'lsp'] as const,
    webSearch: () => ['settings', 'web-search'] as const,
    permissions: () => ['settings', 'permissions'] as const,
    providers: () => ['settings', 'providers'] as const,
    /** The hosted model's models for one account (`hosted_account`), asked of its endpoint. */
    hostedModels: (account: string) => ['settings', 'hosted-models', account] as const,
    providerModels: (providerId: string) => ['settings', 'providers', providerId, 'models'] as const,
    /**
     * Without `credentialId`: the credential in use (and, as a prefix, every
     * account's usage). Deliberately not under `providers()`: that key is
     * invalidated and cancelled by prefix, and must not drag usage with it.
     */
    providerUsage: (providerId: string, credentialId?: string) =>
      credentialId
        ? (['settings', 'provider-usage', providerId, credentialId] as const)
        : (['settings', 'provider-usage', providerId] as const),
  },
  memory: {
    tree: () => ['memory', 'tree'] as const,
    file: (path: string) => ['memory', 'file', path] as const,
  },
  agentProfiles: {
    all: () => ['agent-profiles'] as const,
    list: (workspace?: string | null) => ['agent-profiles', 'list', workspace ?? ''] as const,
    file: (ref: { place: string; file: string; workspace?: string | null; plugin?: string | null } | null) =>
      ['agent-profiles', 'file', ref?.place ?? '', ref?.workspace ?? '', ref?.plugin ?? '', ref?.file ?? ''] as const,
  },
}
