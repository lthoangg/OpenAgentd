// The `agentd` CLI next to the app's server: a run sent from a terminal shows
// up live in a session open in the app, a busy session is refused instead of
// being driven by two processes, and MCP servers and automations changed
// from the CLI are what the app shows.
// Feature notes: ../../features/cli.md
import { spawn } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"

const ROOT = new URL("../../../../../../", import.meta.url).pathname
const TARGET = process.env.CARGO_TARGET_DIR || `${ROOT}appv3/target`
const AGENTD = [`${TARGET}/debug/agentd`, `${TARGET}/release/agentd`].find(existsSync)

export default async function cli({ page, expect, step, newSessionInDemo, send, run, api, history, sessionId, sandbox, open, phone, demo, openInReviewPanel }) {
  const port = new URL(process.env.API).port
  const modelPort = process.env.MODEL_PORT ?? "8792"

  /** `agentd <args>` as this install's user runs it, from the demo folder. */
  const agentd = (args) =>
    new Promise((resolve) => {
      const env = {
        PATH: process.env.PATH,
        HOME: `${sandbox}/home`,
        OPENAGENTD_ENV: "production",
        OPENAGENTD_DATA_DIR: `${sandbox}/data`,
        OPENAGENTD_CONFIG_DIR: `${sandbox}/config`,
        OPENAGENTD_STATE_DIR: `${sandbox}/state`,
        OPENAGENTD_CACHE_DIR: `${sandbox}/cache`,
        OPENAGENTD_WORKSPACE_DIR: `${sandbox}/workspace`,
        LOCALAI_BASE_URL: `http://127.0.0.1:${modelPort}/v1`,
        NO_COLOR: "1",
      }
      const child = spawn(AGENTD, args, { cwd: demo, env, stdio: ["ignore", "pipe", "pipe"] })
      let stdout = ""
      let stderr = ""
      child.stdout.on("data", (d) => (stdout += d))
      child.stderr.on("data", (d) => (stderr += d))
      child.on("close", (code) => resolve({ code, stdout, stderr }))
    })

  await step("precondition: the CLI finds the drive's server as this install's background server", async () => {
    expect(AGENTD, "the drive built agentd").toBeTruthy()
    // What `agentd server start` leaves: the address in server.yaml and the
    // server's pid in the state folder.
    const yaml = `${sandbox}/config/server.yaml`
    const kept = existsSync(yaml) ? readFileSync(yaml, "utf8").split("\n").filter((l) => !/^(host|port):/.test(l)) : []
    writeFileSync(yaml, [`host: 127.0.0.1`, `port: ${port}`, ...kept.filter(Boolean)].join("\n") + "\n")
    writeFileSync(`${sandbox}/state/openagentd.pid`, `pid=${readFileSync(`${sandbox}/api.pid`, "utf8").trim()} state=running\n`)
    const status = await agentd(["server", "status"])
    expect(status.code, status.stdout + status.stderr).toBe(0)
  })

  await step("a session open in the app shows a run sent from the CLI, live", async () => {
    await newSessionInDemo()
    await send(`From the app ${run}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): From the app ${run}`)).toBeVisible()
    const ran = await agentd(["run", "--session", sessionId(), "--output", "result", `From the CLI ${run}`])
    expect(ran.code, ran.stderr).toBe(0)
    const result = JSON.parse(ran.stdout)
    expect(result.session_id).toBe(sessionId())
    expect(result.reply).toContain(`From the CLI ${run}`)
    // No reload: the app's live stream shows the CLI's prompt and reply.
    await expect(page.getByText(`From the CLI ${run}`, { exact: true })).toBeVisible()
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): From the CLI ${run}`)).toBeVisible()
    // The server ran it, unattended.
    const lead = await history(sessionId())
    const prompt = lead.messages.find((m) => m.role === "user" && m.content === `From the CLI ${run}`)
    expect(prompt?.extra?.one_shot_run).toBe(true)
  })

  await step("a run to a session still working in the app is refused, not run twice", async () => {
    await send(`drive:shell ${JSON.stringify({ command: "sleep 6", description: `Wait ${run}` })}`)
    await expect(page.getByRole("button", { name: "Stop", exact: false }).first()).toBeVisible()
    const ran = await agentd(["run", "--session", sessionId(), `Too soon ${run}`])
    expect(ran.code).toBe(1)
    expect(ran.stderr).toContain("busy with another turn")
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")).toBeVisible({ timeout: 20_000 })
    const lead = await history(sessionId())
    expect(lead.messages.some((m) => m.content === `Too soon ${run}`)).toBe(false)
  })

  const name = `cli-${run}`
  const settings = page.getByRole("dialog", { name: "Settings" })
  const serverRow = settings.getByRole("listitem").filter({ has: page.getByRole("button", { name: new RegExp(`^${name}\\b`) }) })
  const openConnectors = async () => {
    await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await settings.getByRole("button", { name: /^Connectors\b/ }).first().click()
    await expect(settings.getByRole("heading", { name: "Connectors", level: 1 })).toBeVisible()
  }

  await step("an MCP server added with `agentd mcp add` is listed in Settings → Connectors", async () => {
    const added = await agentd(["mcp", "add", name, "--", "sh", "-c", "exit 3"])
    expect(added.code, added.stdout + added.stderr).toBe(1) // added, but it cannot start
    expect(added.stdout).toContain("failed to start")
    await openConnectors()
    await expect(serverRow).toBeVisible()
  })

  await step("`agentd mcp remove` takes it out of Settings", async () => {
    const removed = await agentd(["mcp", "remove", "--yes", name])
    expect(removed.code, removed.stderr).toBe(0)
    await openConnectors()
    await expect(settings.getByText(name, { exact: true })).toHaveCount(0)
    const { servers } = await api("GET", "/mcp/servers")
    expect(servers.some((s) => s.name === name)).toBe(false)
  })

  const task = `Task ${run}`
  const slug = `task-${run}`
  /** The task's row line in the Automations tab, read fresh: the tab reads its list when it opens, so close it first. */
  const automationLine = async () => {
    const close = page.getByRole("button", { name: "Close Automations", exact: true })
    if (await close.isVisible()) {
      await close.click()
      // It was the last tab: beside the chat, the canvas closes with it.
      if (!phone) await page.getByRole("complementary", { name: "Canvas" }).waitFor({ state: "hidden" })
    }
    const panel = await openInReviewPanel("Automations", (p) => p.getByText(/They run while it is awake/))
    return panel.getByRole("button", { name: new RegExp(`^${task}`) }).locator("[data-schedule-label]")
  }

  await step("a task paused with `agentd schedule pause` reads paused in Automations", async () => {
    await api("POST", "/scheduler/tasks", { name: task, slug, workspace: demo, schedule_type: "every", every_seconds: 86400, prompt: `scheduled ${run}` })
    const listed = await agentd(["schedule", "list"])
    expect(listed.stdout).toContain(slug)
    await newSessionInDemo()
    await expect(await automationLine()).toHaveText(/^Every .+ · next /)
    const paused = await agentd(["schedule", "pause", slug])
    expect(paused.code, paused.stderr).toBe(0)
    const { tasks } = await api("GET", "/scheduler/tasks")
    expect(tasks.find((t) => t.slug === slug).status).toBe("paused")
    await expect(await automationLine()).toHaveText(/ · paused$/)
  })

  await step("`agentd schedule resume` brings it back, and `rm --yes` deletes it", async () => {
    expect((await agentd(["schedule", "resume", slug])).code).toBe(0)
    await expect(await automationLine()).toHaveText(/ · next /)
    expect((await agentd(["schedule", "rm", "--yes", slug])).code).toBe(0)
    const { tasks } = await api("GET", "/scheduler/tasks")
    expect(tasks.some((t) => t.slug === slug)).toBe(false)
  })
}
