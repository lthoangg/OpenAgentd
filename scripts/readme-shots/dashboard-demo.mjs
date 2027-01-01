// Invented sessions for the dashboard scene: the Dashboard shows what runs now,
// so it would take many live model calls to stage. capture.mjs answers the three
// reads it draws from (the session list, the workspace tree and each checkout's
// status) with this data and leaves every other request to the sandbox.
// Shapes: SessionResponse in web/src/api/types/sessions.ts; `now` labels as
// appv3/crates/agent/src/session_now.rs writes them.

const CODE = "/Users/dev/code"
const TREES = "/Users/dev/.openagentd/worktrees"
const CHAT = "/Users/dev/.openagentd/chat"

const checkout = (repo, name) => (name ? `${TREES}/${repo}/${name}` : `${CODE}/${repo}`)

const tree = {
  repositories: [
    { repo: "linkly", worktrees: ["sqlite", "limiter"] },
    { repo: "pocket-budget", worktrees: ["csv"] },
    { repo: "trailhead", worktrees: ["signup"] },
  ].map(({ repo, worktrees }) => ({
    path: checkout(repo),
    name: repo,
    git: true,
    worktrees: worktrees.map((name) => ({ path: checkout(repo, name), name: `oad/${name}`, managed: true, kind: "worktree" })),
  })),
  chat: { path: CHAT, name: "Chat" },
  groups: [],
}

// checkout → [branch, uncommitted files, ahead, behind]
const STATUS = {
  [checkout("linkly")]: ["main", 0, 0, 0],
  [checkout("linkly", "sqlite")]: ["oad/sqlite", 4, 2, 0],
  [checkout("linkly", "limiter")]: ["oad/limiter", 3, 0, 0],
  [checkout("pocket-budget")]: ["main", 1, 0, 1],
  [checkout("pocket-budget", "csv")]: ["oad/csv", 2, 1, 0],
  [checkout("trailhead")]: ["main", 5, 0, 0],
  [checkout("trailhead", "signup")]: ["oad/signup", 1, 3, 0],
}

function status(workspace) {
  const [branch, unstaged, ahead, behind] = STATUS[workspace] ?? [null, 0, null, null]
  return {
    workspace,
    name: workspace.split("/").pop(),
    is_git_repo: branch !== null,
    branch,
    dirty: { staged: 0, unstaged, untracked: 0 },
    head: null,
    commits_ahead: ahead,
    commits_behind: behind,
    upstream: branch ? `origin/${branch}` : null,
  }
}

const tool = (label, edits) => ({ kind: "tool", label, ...(edits ? { edits: true } : {}) })
const WORKING = { activity: "working", running: true }
const NEEDS_YOU = { activity: "needs_input", running: true, needs_input: true }
const WAITING = { activity: "waiting", running: false, background_work: true }

// [id, title, workspace, minutes since its last message, fields]
const SESSIONS = [
  ["lead", "Harden the links API", checkout("linkly"), 26,
    { ...WAITING, now: { kind: "waiting", label: "Waiting for its agents" }, agents: { count: 2, running: true } }],
  ["sqlite", "agent#1: Move link storage to SQLite", checkout("linkly", "sqlite"), 18,
    { ...WORKING, agent_name: "agent#1", parent_session_id: "lead", now: tool("shell bun test", true) }],
  ["limiter", "agent#2: Add a per-IP rate limiter", checkout("linkly", "limiter"), 17,
    { ...WORKING, agent_name: "agent#2", parent_session_id: "lead", now: tool("patch · limiter.ts", true) }],
  ["redirect", "Log slow redirects", checkout("linkly"), 4,
    { ...NEEDS_YOU, now: { kind: "question", label: "Waiting for your approval" } }],
  ["reports", "Plan monthly budget reports", checkout("pocket-budget"), 9,
    { ...NEEDS_YOU, plan_review: true, now: { kind: "question", label: "Plan waits for your review" } }],
  ["rounding", "Fix rounding in currency totals", checkout("pocket-budget"), 12,
    { ...WAITING, now: { kind: "waiting", label: "Waiting for bun run build" } }],
  ["csv", "Import bank statements from CSV", checkout("pocket-budget", "csv"), 7,
    { ...WORKING, now: tool("read · src/import/csv.ts") }],
  ["react", "Upgrade to React 19", checkout("trailhead"), 31,
    { ...WORKING, now: tool("shell bun run typecheck", true) }],
  ["search-tests", "Write tests for trail search", checkout("trailhead"), 5,
    { ...WORKING, now: tool("patch · search.test.ts", true) }],
  ["signup", "Build the signup form", checkout("trailhead", "signup"), 3,
    { ...NEEDS_YOU, now: { kind: "question", label: "Asks: Should signup require a verified email?" } }],
  ["db-compare", "Compare SQLite and Postgres for a small app", CHAT, 2,
    { ...WORKING, now: tool("web · sqlite vs postgres for small apps") }],
]

function sessions() {
  const now = Date.now()
  const at = (minutes) => new Date(now - minutes * 60_000).toISOString()
  return SESSIONS.map(([id, title, workspace, minutes, fields]) => ({
    id: `demo-${id}`,
    title,
    agent_name: null,
    workspace,
    created_at: at(minutes + 20),
    updated_at: at(minutes),
    last_message_at: at(minutes),
    ...fields,
    parent_session_id: fields.parent_session_id ? `demo-${fields.parent_session_id}` : null,
  }))
}

/** The session list as GET /agent/sessions filters it, for the filters the app sends. */
function sessionPage(params) {
  let list = sessions()
  if (params.get("active") === "true") list = list.filter((s) => s.activity !== "idle")
  const workspaces = [...params.getAll("workspaces"), ...params.getAll("workspace")]
  if (workspaces.length) list = list.filter((s) => workspaces.includes(s.workspace))
  if (params.get("parent")) list = list.filter((s) => s.parent_session_id === params.get("parent"))
  if (params.get("top_level") === "true") list = list.filter((s) => !s.parent_session_id)
  if (params.get("pinned") === "true") list = []
  const q = params.get("q")?.toLowerCase()
  if (q) list = list.filter((s) => s.title.toLowerCase().includes(q))
  return { data: list, next_cursor: null, has_more: false }
}

/** Answer the Dashboard's three reads in `ctx` with the demo data. */
export async function routeDashboardDemo(ctx) {
  const json = (route, body) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
  await ctx.route(
    (url) => url.pathname === "/api/agent/sessions",
    (route) => (route.request().method() === "GET" ? json(route, sessionPage(new URL(route.request().url()).searchParams)) : route.fallback()),
  )
  await ctx.route((url) => url.pathname === "/api/agent/workspace/tree", (route) => json(route, tree))
  await ctx.route(
    (url) => url.pathname === "/api/agent/workspace/status",
    (route) => json(route, status(new URL(route.request().url()).searchParams.get("workspace"))),
  )
}
