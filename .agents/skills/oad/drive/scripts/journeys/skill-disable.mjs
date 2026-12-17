// Settings → Skills: a skill's Enabled row switches it off for this app alone
// from the next message, leaving its folder and SKILL.md exactly as they were,
// and Delete stays in its own row and is still the one action that removes the
// folder.
// Feature notes: ../../features/skill-disable.md
import { existsSync, readFileSync } from "node:fs"

export default async function skillDisable({ page, expect, step, open, send, api, phone, run, sandbox, modelRequests, newSessionInDemo, sessionId }) {
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const transcript = page.getByLabel("Transcript")
  const name = `drive-off-${run}`
  const dir = `${sandbox}/config/skills/${name}`
  const content = `---\nname: ${name}\ndescription: Journey skill ${run}\n---\nDo the thing.\n`
  // A row: the button that opens it starts with the skill's name.
  const row = () => dialog.getByRole("listitem").filter({ has: page.getByRole("button", { name: new RegExp(`^${name}\\b`) }) })
  const openRow = async () => row().getByRole("button", { name: new RegExp(`^${name}\\b`) }).click()
  // Settings opens from the home screen at both widths, and leaving it is a
  // navigation back to the session, so neither step depends on a dialog close.
  let sid = ""
  const openSkills = async () => {
    await open("/")
    // A phone restores the last session on "/": its back button leads to the
    // screen that carries Settings, which a desktop shows at once.
    const settings = page.getByRole("button", { name: "Settings", exact: true })
    const back = page.getByRole("button", { name: "Back to Sessions" })
    await back.or(settings).first().waitFor()
    if (await back.isVisible()) await back.click()
    await settings.click()
    await dialog.getByRole("button", { name: /^Skills\b/ }).first().click()
    await expect(dialog.getByRole("heading", { name: "Skills", level: 1 })).toBeVisible()
  }
  const backToSession = async () => {
    await open(`/${sid}`)
    await expect(page.getByRole("textbox", { name: "Message input" })).toBeVisible()
  }
  // A page crossfades in, so its picture is taken after the frame it lands on.
  const settle = () => page.waitForTimeout(250)
  // The app's own record of which skills are off, keyed by folder.
  const state = () => JSON.parse(readFileSync(`${sandbox}/config/skills.json`, "utf8"))
  const off = (n) => state().disabled.some((p) => p.endsWith(`/skills/${n}`))
  // What the app sent the model for the turn that carried `text`.
  const askedFor = (text) => {
    const asked = modelRequests().filter((r) => JSON.stringify(r.request.messages ?? []).includes(text))
    expect(asked.length).toBe(1)
    const messages = asked[0].request.messages
    const last = String(messages.at(-1)?.content ?? "")
    // Notes are append-only, so the list a session is told about now is the
    // newest one in the last message, not the first note the session saved.
    return { all: JSON.stringify(messages), newest: last.slice(last.lastIndexOf("<available_skills>")) }
  }

  try {
    await api("POST", "/skills", { name, content })

    await step("the session's first note lists the skill while it is on", async () => {
      await newSessionInDemo()
      await send(`listing ${run}`)
      await expect(transcript.getByText(`Stub reply (chat): listing ${run}`)).toBeVisible()
      expect(askedFor(`listing ${run}`).newest).toContain(`- **${name}**: Journey skill ${run}`)
      sid = sessionId()
    })

    await step("Settings → Skills lists it with no state mark", async () => {
      await openSkills()
      await expect(row().getByText("From config", { exact: true })).toBeVisible()
      await expect(row().getByText("Disabled", { exact: true })).toHaveCount(0)
      await settle()
    })

    await step("its editor's Enabled row turns it off, and the file keeps every byte", async () => {
      await openRow()
      await expect(dialog.getByRole("heading", { name, level: 1 })).toBeVisible()
      await expect(dialog.getByText("Off hides it from this app's agents from your next message. Its file stays; /name still runs it.")).toBeVisible()
      await dialog.getByRole("switch", { name: `Turn off ${name}` }).click()
      await expect(dialog.getByRole("switch", { name: `Turn on ${name}` })).toHaveAttribute("aria-checked", "false")
      // The state lives beside the skill: the file on disk is the one we wrote.
      expect(readFileSync(`${dir}/SKILL.md`, "utf8")).toBe(content)
      expect(off(name)).toBe(true)
      expect((await api("GET", `/skills/${name}`)).disabled).toBe(true)
    })

    await step("the Delete row sits at the foot of the editor, apart from the switch", async () => {
      const del = dialog.getByRole("button", { name: "Delete…" })
      await del.scrollIntoViewIfNeeded()
      await expect(del).toBeVisible()
      await expect(dialog.getByText("Deletes its SKILL.md. Agents stop seeing it from the next message.")).toBeVisible()
      // Turning the switch off deleted nothing: the switch is still its own row.
      await expect(dialog.getByRole("switch", { name: `Turn on ${name}` })).toHaveCount(1)
      await settle()
    })

    await step("the next message is told the skill left the list, and /name still runs it", async () => {
      await backToSession()
      await send(`after-off ${run}`)
      await expect(transcript.getByText(`Stub reply (chat): after-off ${run}`)).toBeVisible()
      const said = askedFor(`after-off ${run}`).newest
      expect(said).toContain(`Skills removed (they can no longer be loaded): ${name}`)
      expect(said).not.toContain(`- **${name}**`)
      // Typed by hand, the skill still runs: the body reaches the model.
      await send(`/${name}`)
      await expect(transcript.getByText(new RegExp(`^Stub reply \\(chat\\): /${name}`))).toBeVisible()
      expect(askedFor(`/${name}`).all).toContain("Do the thing.")
    })

    await step("back on the list the row is marked Disabled", async () => {
      await openSkills()
      await expect(row().getByText("Disabled", { exact: true })).toBeVisible()
      await settle()
    })

    await step("turning it on clears the mark", async () => {
      await openSkills()
      await expect(row().getByText("Disabled", { exact: true })).toBeVisible()
      await openRow()
      await dialog.getByRole("switch", { name: `Turn on ${name}` }).click()
      await expect(dialog.getByRole("switch", { name: `Turn off ${name}` })).toHaveAttribute("aria-checked", "true")
      expect(off(name)).toBe(false)
      await dialog.getByRole("button", { name: "Back to Skills" }).click()
      await expect(row().getByText("Disabled", { exact: true })).toHaveCount(0)
      await settle()
    })

    await step("the message after it is told the skill is back", async () => {
      await backToSession()
      await send(`after-on ${run}`)
      await expect(transcript.getByText(`Stub reply (chat): after-on ${run}`)).toBeVisible()
      const said = askedFor(`after-on ${run}`).newest
      expect(said).toContain("Skills added:")
      expect(said).toContain(`- **${name}**: Journey skill ${run}`)
    })

    await step("a built-in turns off too, keeps its own file, and has no Delete row", async () => {
      await openSkills()
      const before = (await api("GET", "/skills/self-healing")).content
      await dialog.getByRole("button", { name: /^self-healing\b/ }).first().click()
      await expect(dialog.getByRole("heading", { name: "self-healing", level: 1 })).toBeVisible()
      await expect(dialog.getByRole("button", { name: "Delete…" })).toHaveCount(0)
      await dialog.getByRole("switch", { name: "Turn off self-healing" }).click()
      await expect(dialog.getByRole("switch", { name: "Turn on self-healing" })).toHaveAttribute("aria-checked", "false")
      // The switch writes the entry; wait for the server, not the repaint.
      await expect.poll(async () => (await api("GET", "/skills/self-healing")).disabled).toBe(true)
      // The switch never edits the file a built-in ships with.
      expect((await api("GET", "/skills/self-healing")).content).toBe(before)
      await dialog.getByRole("switch", { name: "Turn on self-healing" }).click()
      await expect.poll(async () => (await api("GET", "/skills/self-healing")).disabled).toBe(false)
      await settle()
    })

    await step("Delete keeps its own row at the foot, with its own dialog, and removes the folder", async () => {
      await openSkills()
      await openRow()
      const toggle = dialog.getByRole("switch", { name: `Turn off ${name}` })
      const del = dialog.getByRole("button", { name: "Delete…" })
      await expect(toggle).toBeVisible()
      await expect(del).toBeVisible()
      await del.click()
      // The confirmation's title wraps the name in curly quotes.
      const confirm = page.getByRole("dialog", { name: new RegExp(`^Delete .${name}.\\?$`) })
      await expect(confirm.getByText(/This can't be undone\./)).toBeVisible()
      await confirm.getByRole("button", { name: "Delete skill" }).click()
      await expect(row()).toHaveCount(0)
      // The server removes the folder and its entry; wait for both, not the row alone.
      await expect.poll(() => existsSync(dir), { timeout: 5000 }).toBe(false)
      await expect.poll(() => off(name), { timeout: 5000 }).toBe(false)
      await settle()
    })
  } finally {
    // A failed run leaves the skill behind: remove it so the next one starts clean.
    await api("DELETE", `/skills/${name}`).catch(() => {})
  }
}
