// Ask the agent to rename and pin the session: it runs `agentd sessions`, and
// the open app shows the change without a reload. The command finds no
// background server here, as beside the desktop app.
// Feature notes: ../../features/session-commands.md
import { existsSync } from "node:fs"

// By its path: an older agentd installed on this machine comes first on PATH.
const ROOT = new URL("../../../../../../", import.meta.url).pathname
// Where drive.sh built it.
const TARGET = process.env.CARGO_TARGET_DIR || `${ROOT}appv3/target`
const AGENTD = [`${TARGET}/debug/agentd`, `${TARGET}/release/agentd`].find(existsSync)

export default async function sessionCommands({ page, expect, step, newSessionInDemo, seedSession, send, api, run, phone, sessionId, sandbox }) {
  // The agent's shell drops OPENAGENTD_*, and this install's folders are not the default ones.
  const env = `OPENAGENTD_ENV=production OPENAGENTD_DATA_DIR=${sandbox}/data OPENAGENTD_CONFIG_DIR=${sandbox}/config OPENAGENTD_STATE_DIR=${sandbox}/state`
  const agentd = (args) => `drive:shell ${JSON.stringify({ command: `${env} ${AGENTD} sessions ${args}` })}`
  const list = page.getByRole("complementary").first()
  const pinned = page.getByRole("region", { name: "Pinned" })
  const backToList = async () => {
    if (phone) await page.getByRole("button", { name: "Back to Sessions" }).click()
  }

  const title = `Release notes ${run}`
  await step("the agent renames its own session: the open chat shows the title", async () => {
    await newSessionInDemo()
    await send(agentd(`rename '${title}'`))
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")).toBeVisible()
    await expect.poll(async () => (await api("GET", `/agent/sessions/${sessionId()}`)).title).toBe(title)
    await expect(page.getByRole(phone ? "banner" : "main").getByText(title, { exact: true }).first()).toBeVisible()
  })

  await step("it pins the session: the list shows it under Pinned", async () => {
    await send(agentd("pin"))
    await expect.poll(async () => Boolean((await api("GET", `/agent/sessions/${sessionId()}`)).pinned_at)).toBe(true)
    await backToList()
    await expect(pinned.getByText(title)).toBeVisible()
  })

  await step("asked from another chat, it renames and unpins this one: the open list follows", async () => {
    const id = (await api("GET", "/agent/sessions?pinned=true")).data.find((s) => s.title === title).id
    const renamed = `Budget ${run}`
    await seedSession(agentd(`rename '${renamed}' --session ${id}`))
    await expect(pinned.getByText(renamed)).toBeVisible()
    await seedSession(agentd(`unpin ${id}`))
    await expect(pinned.getByText(renamed)).toHaveCount(0)
    await expect(list.getByText(renamed).first()).toBeVisible()
  })
}
