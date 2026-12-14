// Agent profiles: Settings → Agents lists the default agent; New agent
// writes a global profile file; New session's Agent chip starts a session as
// it, on its instructions, and the header names it; the lead hands work to
// it with `team(agent=…)`, and that session runs the profile as `<name>#1`.
// Feature notes: ../../features/agent-profiles.md
import { readFileSync } from "node:fs"

export default async function agentProfiles({ page, expect, step, open, api, history, run, newSessionInDemo, send, sessionId, modelRequests }) {
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const name = `notes-${run}`
  const rule = `Profile rule ${run}: answer in notes.`
  const until = async (what, fn, ms = 30_000) => {
    for (let t = 0; t < ms; t += 250) {
      const v = await fn()
      if (v) return v
      await new Promise((r) => setTimeout(r, 250))
    }
    throw new Error(`timed out waiting for ${what}`)
  }
  const sentWith = (text) => modelRequests().map((r) => JSON.stringify(r.request)).filter((r) => r.includes(text))

  await step("Settings → Agents lists the default agent under Global", async () => {
    await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await dialog.getByRole("button", { name: "Agents", exact: true }).first().click()
    await expect(dialog.getByRole("heading", { name: "Agents", level: 1 })).toBeVisible()
    const global = dialog.getByRole("region", { name: /^Global \d+$/ })
    await expect(global.getByText("openagentd", { exact: true })).toBeVisible()
    await expect(global.getByText("You can start").first()).toBeVisible()
  })

  await step("New agent writes a global profile file", async () => {
    await dialog.getByRole("button", { name: "New agent" }).click()
    await dialog.getByLabel("Name", { exact: true }).fill(name)
    await dialog.getByLabel("Description", { exact: true }).fill(`Writes notes for ${run}.`)
    await dialog.getByLabel("Instructions", { exact: true }).fill(rule)
    await page.getByRole("region", { name: "Unsaved changes" }).getByRole("button", { name: /^Create agent/ }).click()
    const saved = await until("the saved profile", async () => (await api("GET", "/agent-profiles")).profiles.find((p) => p.name === name))
    expect(saved.source).toBe("global")
    const file = readFileSync(saved.path, "utf8")
    expect(file).toContain(`name: ${name}`)
    expect(file).toContain(rule)
  })

  await step("New session starts as the profile, on its instructions, and the header names it", async () => {
    await newSessionInDemo()
    await page.getByRole("button", { name: "Agent: openagentd. Change agent" }).click()
    await page.getByRole("option", { name: new RegExp(`^${name}`) }).click()
    await expect(page.getByRole("button", { name: `Agent: ${name}. Change agent` })).toBeVisible()
    await send(`First ${run}`)
    const id = await until("the new session's address", async () => sessionId())
    await until("the reply", async () => !(await history(id)).running && sentWith(`First ${run}`).length > 0)
    expect(sentWith(`First ${run}`).every((r) => r.includes(rule))).toBe(true)
    expect((await api("GET", `/agent/sessions/${id}`)).agent_profile).toBe(name)
    await expect(page.getByText(`Agent: ${name}`, { exact: true }).first()).toBeAttached()
  })

  await step("the lead hands work to the profile, which runs it as its own session", async () => {
    await newSessionInDemo()
    await expect(page.getByRole("button", { name: "Agent: openagentd. Change agent" })).toBeVisible()
    await send(`Hand off ${run} drive:team {"agent": "${name}", "message": "Write notes ${run}"}`)
    const lead = await until("the new session's address", async () => sessionId())
    const member = await until("the profile's report", async () => {
      const { team } = await api("GET", `/agent/sessions/${lead}/team`)
      return team.find((m) => m.handle === `${name}#1` && m.status === "answered")
    })
    expect((await api("GET", `/agent/sessions/${member.session_id}`)).agent_profile).toBe(name)
    const delegate = sentWith(`Write notes ${run}`).filter((r) => !r.includes(`drive:team`))
    expect(delegate.length).toBeGreaterThan(0)
    expect(delegate.every((r) => r.includes(rule))).toBe(true)
    // The lead runs the default agent: none of its requests carry the rule.
    expect(sentWith(`Hand off ${run}`).some((r) => r.includes(rule))).toBe(false)
  })

  await step("delete the profile", async () => {
    await api("DELETE", `/agent-profiles?scope=global&name=${name}`)
    expect((await api("GET", "/agent-profiles")).profiles.some((p) => p.name === name)).toBe(false)
  })
}
