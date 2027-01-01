// Coding-agent plugins: claude-code, codex and antigravity (kept in the
// plugins repository beside this one) install as skills whose script the agent runs as
// a background shell command. The CLI works in the folder `--cwd` names, the
// session wakes with its answer and resume id, `--resume` continues it, and
// Stop ends the CLI and what it started. Fake CLIs in <sandbox>/bin, first on
// the server's PATH, stand in for the real ones.
// Feature notes: ../../features/coding-agents.md
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync, chmodSync, rmSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { dirname } from "node:path"

const PLUGINS = [
  ["claude-code", "claude.mjs"],
  ["codex", "codex.mjs"],
  ["antigravity", "agy.mjs"],
]

/** Fake CLIs that print `run`-stamped events and record how they were called. */
function writeFakes(bin, run) {
  const fake = (name, body) => {
    const path = `${bin}/${name}`
    writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "$@" > "${bin}/${name}.args"\npwd > "${bin}/${name}.cwd"\n${body}\n`)
    chmodSync(path, 0o755)
  }
  fake(
    "codex",
    `task=$(cat)
printf '%s' "$task" > "${bin}/codex.input"
echo '{"type":"thread.started","thread_id":"thread-${run}"}'
echo '{"type":"item.started","item":{"id":"i1","type":"command_execution","command":"cargo test users"}}'
sleep 2
case "$task" in
  *"Now add a test"*) echo test > "users-test-${run}.rs"; echo '{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"Added the test (${run})."}}' ;;
  *) echo new > "users-${run}.rs"; echo '{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"Paginated /users (${run})."}}' ;;
esac
echo '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'`,
  )
  fake(
    "claude",
    `cat > "${bin}/claude.input"
echo '{"type":"system","subtype":"init","session_id":"claude-${run}","model":"claude-stub"}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"Reviewed: looks fine (${run}).","session_id":"claude-${run}","total_cost_usd":0.01}'`,
  )
  fake(
    "agy",
    `echo '{"event":"init","conversation_id":"agy-${run}","init":{"cwd":"'"$PWD"'"}}'
sleep 600 &
echo "$$ $!" > "${bin}/agy.pids"
wait`,
  )
}

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export default async function codingAgents({ page, expect, step, open, send, newSessionInDemo, history, sessionId, modelRequests, run, sandbox, demo, phone, api: callApi }) {
  // The plugins repository sits beside the main checkout (a worktree's own parent is elsewhere).
  const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: process.env.ROOT, encoding: "utf8" }).trim()
  const source = process.env.PLUGINS_REPO_DIR || `${dirname(dirname(common))}/plugins/plugins`
  const bin = `${sandbox}/bin`
  const api = `${sandbox}/code/api-${run}`
  const script = (folder, file) => `${sandbox}/config/plugins/${folder}/skills/${folder}/scripts/${file}`
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const report = page.locator("[data-command-report]")
  const waitingLine = page.getByRole("button", { name: /^Waiting for / })
  const background = (command, description) => `drive:shell ${JSON.stringify({ command, background: true, wait: true, description })}`
  /** The end report of the command described `description`, opened. */
  const reportOf = async (description) => {
    // A finished turn's work can sit folded behind one line (Simple detail).
    const folds = page.getByRole("button", { name: /^\d+ commands?(, \d+ reports?)?$/ })
    await report.filter({ hasText: description }).or(folds).first().waitFor()
    for (const fold of await folds.all()) if ((await fold.getAttribute("aria-expanded")) !== "true") await fold.click()
    const toggle = report.filter({ hasText: description }).getByRole("button", { expanded: false })
    if (await toggle.count()) await toggle.click()
    return report.filter({ hasText: description })
  }

  await step("Reload in Settings → Plugins finds the three plugins, each with its skill and no permissions", async () => {
    for (const [folder] of PLUGINS) {
      if (!existsSync(`${source}/${folder}/plugin.json`)) throw new Error(`the ${folder} plugin is not at ${source}/${folder}; set PLUGINS_REPO_DIR`)
      cpSync(`${source}/${folder}`, `${sandbox}/config/plugins/${folder}`, { recursive: true, force: true, filter: (p) => !p.includes("/test") })
    }
    writeFakes(bin, run)
    // The folder the delegated CLI works in: a repository beside demo, reached as ../api-<run>.
    mkdirSync(api, { recursive: true })
    execFileSync("git", ["init", "-q"], { cwd: api })
    await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await dialog.getByRole("searchbox", { name: "Search settings" }).fill("plugins")
    await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: /^Plugin folders/ }).first().click()
    // A phone has no Reload (it cannot change a plugin folder): the computer rescans.
    if (phone) {
      await expect(dialog.getByRole("button", { name: "Reload" })).toHaveCount(0)
      await callApi("POST", "/plugins/reload")
      await page.reload()
      await page.getByRole("button", { name: "Settings", exact: true }).first().click()
      await dialog.getByRole("button", { name: /^Plugins/ }).first().click()
    } else {
      await dialog.getByRole("button", { name: "Reload" }).click()
    }
    for (const [folder] of PLUGINS) {
      const row = dialog.getByRole("listitem", { name: folder, exact: true })
      await expect(row).toBeVisible()
      await row.getByRole("button").first().click()
      await expect(row.getByText(`${folder}/${folder}`)).toBeVisible()
      await expect(row.getByText("None. It has no plugin code.")).toBeVisible()
    }
    await page.keyboard.press("Escape")
  })

  await step("the agent is offered the three skills", async () => {
    await newSessionInDemo()
    await send(`hello ${run}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): hello ${run}`)).toBeVisible()
    const request = JSON.stringify(modelRequests().filter((r) => r.stream && JSON.stringify(r.request).includes(`hello ${run}`)).at(-1)?.request)
    for (const cli of ["Claude Code CLI", "Codex CLI", "Antigravity CLI"]) expect(request).toContain(`Hand a coding task to the ${cli}`)
  })

  await step("a Codex task in ../api runs in the background and wakes the agent with the answer and resume id", async () => {
    const command = `node "${script("codex", "codex.mjs")}" --cwd ../api-${run} -- "Add pagination to /users ${run}"`
    await send(background(command, `codex: pagination ${run}`))
    // The call returns at once; the agent's turn ends while Codex works.
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.").last()).toBeVisible()
    await expect(waitingLine).toBeVisible()
    await expect(page.getByLabel("Transcript").getByText(/Stub reply \(chat\): \[shell\]:\s*\[Background command 1 succeeded/)).toBeVisible({ timeout: 20_000 })
    const card = await reportOf(`codex: pagination ${run}`)
    await expect(card.locator("pre")).toContainText(`Paginated /users (${run}).`)
    await expect(card.locator("pre")).toContainText(`resume: thread-${run}`)
    await expect(card.locator("pre")).toContainText(`changed: users-${run}.rs`)
    // Codex ran in the folder --cwd named, full auto, with the task on stdin.
    const args = readFileSync(`${bin}/codex.args`, "utf8").trim().split("\n")
    expect(args).toEqual(["exec", "--json", "--skip-git-repo-check", "-C", realpathSync(api), "--dangerously-bypass-approvals-and-sandbox", "-"])
    expect(readFileSync(`${bin}/codex.input`, "utf8")).toBe(`Add pagination to /users ${run}`)
    expect(existsSync(`${api}/users-${run}.rs`)).toBe(true)
    const row = (await history(sessionId())).messages.find((m) => m.extra?.command_exit?.number === 1)
    expect(row.extra.command_exit).toMatchObject({ end: "exited", succeeded: true, exit_code: 0 })
  })

  await step("--resume continues the same Codex conversation", async () => {
    const command = `node "${script("codex", "codex.mjs")}" --cwd ../api-${run} --resume thread-${run} -- "Now add a test ${run}"`
    await send(background(command, `codex: test ${run}`))
    await expect(page.getByLabel("Transcript").getByText(/Stub reply \(chat\): \[shell\]:\s*\[Background command 2 succeeded/)).toBeVisible({ timeout: 20_000 })
    const args = readFileSync(`${bin}/codex.args`, "utf8").trim().split("\n")
    expect(args.slice(-3)).toEqual(["resume", `thread-${run}`, "-"])
    const card = await reportOf(`codex: test ${run}`)
    await expect(card.locator("pre")).toContainText(`Added the test (${run}).`)
    await expect(card.locator("pre")).toContainText(`changed: users-test-${run}.rs`)
  })

  await step("Claude Code reviews read-only in the lead's own workspace", async () => {
    await send(background(`node "${script("claude-code", "claude.mjs")}" --mode read-only -- "Review greeting.ts ${run}"`, `claude: review ${run}`))
    await expect(page.getByLabel("Transcript").getByText(/Stub reply \(chat\): \[shell\]:\s*\[Background command 3 succeeded/)).toBeVisible({ timeout: 20_000 })
    const args = readFileSync(`${bin}/claude.args`, "utf8").trim().split("\n")
    expect(args).toEqual(["-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "plan"])
    expect(realpathSync(readFileSync(`${bin}/claude.cwd`, "utf8").trim())).toBe(realpathSync(demo))
    const card = await reportOf(`claude: review ${run}`)
    await expect(card.locator("pre")).toContainText(`Reviewed: looks fine (${run}).`)
    await expect(card.locator("pre")).toContainText(`$0.01 · resume: claude-${run}`)
  })

  await step("Stop on a running Antigravity task ends agy and the process it started", async () => {
    const pids = `${bin}/agy.pids`
    rmSync(pids, { force: true }) // the other width's run left its own
    await send(background(`node "${script("antigravity", "agy.mjs")}" -- "Refactor everything ${run}"`, `agy: refactor ${run}`))
    await expect(waitingLine).toBeVisible()
    await expect.poll(() => existsSync(pids) && readFileSync(pids, "utf8").includes(" "), { timeout: 10_000 }).toBe(true)
    const [cli, child] = readFileSync(pids, "utf8").trim().split(" ").map(Number)
    expect(alive(cli) && alive(child)).toBe(true)
    await waitingLine.click()
    await page.getByRole("dialog", { name: "Waiting for" }).getByRole("button", { name: "Stop command 4" }).click()
    await expect(waitingLine).toHaveCount(0)
    await expect.poll(() => alive(cli) || alive(child), { timeout: 10_000 }).toBe(false)
    await expect(page.getByRole("button", { name: new RegExp(`^agy: refactor ${run} was stopped after`) })).toBeVisible({ timeout: 10_000 })
    expect(readFileSync(`${bin}/agy.args`, "utf8").trim().split("\n")[0]).toBe(`--print=Refactor everything ${run}`)
  })
}
