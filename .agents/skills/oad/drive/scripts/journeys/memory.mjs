// A `memory` tool call: the closed row says what was saved and how full the
// page is, the open row shows the added line (no Undo, no repeated result),
// Open page shows it in Settings → Memory with its room, and the model made
// one call, no read. With no pages, Settings → Memory offers "Tell the agent
// about you" before "Create page" (whole on a phone), and it closes Settings,
// opens a new session and opens the form there.
// Feature notes: ../../features/memory.md
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"

const SHOTS = process.env.OUT_DIR

export default async function memory({ page, expect, step, newSessionInDemo, send, run, api, phone, width, open, modelRequests, sandbox }) {
  const fact = `- Shell: fish on Linux (${run}).`
  const row = page.getByRole("button", { name: "Expand memory details" })
  const folded = page.getByRole("button", { name: "1 memory update", exact: true })
  // A phone folds a turn's tool rows into "1 memory update"; each save is a
  // new turn, so open the newest group when this turn's row is not shown yet.
  const unfold = async (rowsBefore) => {
    await expect(async () => {
      if ((await row.count()) > rowsBefore) return
      const newest = folded.last()
      if ((await newest.getAttribute("aria-expanded")) !== "true") await newest.click()
      expect(await row.count()).toBeGreaterThan(rowsBefore)
    }).toPass()
  }
  const userPage = async () => (await api("GET", "/agent/memory/file?path=user.md").catch(() => ({ content: "" }))).content ?? ""
  const finished = page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")
  const save = async () => {
    // Each save is its own turn: wait for this one's answer, not the last one's.
    const before = await finished.count()
    const rowsBefore = await row.count()
    await send(`drive:memory {"page": "user.md", "text": "${fact}"}`)
    await expect(finished).toHaveCount(before + 1)
    await unfold(rowsBefore)
  }

  // The sandbox's memory is every journey's: leave it as this one found it.
  // A fresh sandbox has no pages yet, so "as found" may mean "absent".
  const prefs = `${sandbox}/config/memory/preferences.md`
  const user = `${sandbox}/config/memory/user.md`
  const snapshot = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null)
  const restore = (path, text) => (text === null ? rmSync(path, { force: true }) : writeFileSync(path, text))
  const prefsBefore = snapshot(prefs)
  const userBefore = snapshot(user)
  const memoryDir = `${sandbox}/config/memory`
  const aside = `${sandbox}/config/memory.aside`
  try {
    await step("start a new session in demo", async () => {
      await newSessionInDemo()
    })

    await step("the agent saves a fact in one call and the row says how full the page is", async () => {
      await save()
      await expect(row.last()).toContainText("save")
      await expect(row.last()).toContainText("user.md")
      await expect(row.last()).toContainText("saved")
      // The meta column says how full the page is, where other rows give their time.
      await expect(row.last()).toContainText(/\d+ \/ 1,000/)
      await expect(page.getByRole("button", { name: /^Undo/ })).toHaveCount(0)
      expect(await userPage()).toContain(fact)
      const asked = modelRequests().filter((r) => r.stream && typeof r.answer?.[1] === "string" && r.answer[1].includes(run))
      expect(asked.map((r) => r.answer[0])).toEqual(["memory"])
    })

    await step("the open row shows the added line, not the result again", async () => {
      await row.last().click()
      await expect(page.getByRole("button", { name: "Collapse change" }).last()).toBeVisible()
      await expect(page.getByLabel("Transcript").getByText(fact, { exact: true }).last()).toBeVisible()
      await expect(page.getByLabel("Transcript").getByText(/^Saved to user\.md/)).toHaveCount(0)
      // Open, the row's name says Collapse.
      await page.getByRole("button", { name: "Collapse memory details" }).last().click()
    })

    await step("Open page shows the saved page in Settings with its room", async () => {
      await save()
      // Set up the next step's page too: Settings lists pages as it opens.
      writeFileSync(prefs, `# User Preferences\n\n- ${"Keep it short. ".repeat(110)}(${run})\n`)
      await page.getByRole("button", { name: "Open user.md in Settings" }).last().click()
      const editor = phone ? page.getByRole("textbox", { name: "Edit user.md" }) : page.getByPlaceholder("Markdown content…")
      await expect(editor).toHaveValue(new RegExp(fact.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
      if (!phone) await expect(page.getByText(/^\d+ \/ 1,000$/).first()).toBeVisible()
    })

    await step("a preferences page longer than a session shows is flagged in Settings", async () => {
      if (phone) await page.getByRole("button", { name: "Back to Memory" }).click()
      const row = page.getByRole("button", { name: /^preferences\.md/ })
      await expect(row).toContainText(/1,\d{3} \/ 1,500/)
      await row.click()
      await expect(page.getByText(/Each session shows only the first 1,500 characters of this page/)).toBeVisible()
    })

    const dialog = page.getByRole("dialog", { name: "Settings" })
    const tell = dialog.getByRole("button", { name: "Tell the agent about you" })
    // The page in both themes, for the evidence folder.
    const shoot = async (name) => {
      if (!SHOTS) return
      for (const theme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme: theme })
        await page.waitForTimeout(250)
        await page.screenshot({ path: `${SHOTS}/memory-${width}-${name}-${theme}.png` })
      }
      await page.emulateMedia({ colorScheme: null })
    }

    await step("with no pages, Memory offers Tell the agent about you before Create page, in view", async () => {
      // Move the sandbox's pages aside: the list is empty until they come back.
      renameSync(memoryDir, aside)
      mkdirSync(memoryDir)
      // A reload closes the Settings the last step left open.
      await open("/")
      await page.getByRole("button", { name: "Settings", exact: true }).click()
      await dialog.getByRole("button", { name: /^Memory(?![\w])/ }).first().click()
      await expect(dialog.getByText("No memory pages yet")).toBeVisible()
      const create = dialog.getByRole("button", { name: "Create page", exact: true })
      await expect(tell).toBeVisible()
      await expect(create).toBeVisible()
      const [a, b] = [await tell.boundingBox(), await create.boundingBox()]
      // Side by side or stacked, the primary action comes first.
      expect(a.y < b.y || (a.y === b.y && a.x < b.x)).toBe(true)
      // Neither button is cut off by the pages list: what is drawn at its centre is the button itself.
      for (const button of [tell, create]) {
        expect(await button.evaluate((el) => {
          const box = el.getBoundingClientRect()
          return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
        })).toBe(true)
      }
      await shoot("empty")
    })

    await step("Tell the agent about you closes Settings, opens a new session and the form", async () => {
      await tell.click()
      await expect(dialog).toHaveCount(0)
      const form = page.getByRole("dialog", { name: "Tell the agent about you" })
      await expect(form).toBeVisible()
      await expect(page.getByRole("textbox", { name: "Message input" })).toBeVisible()
      await expect(form.getByRole("button", { name: "Send" })).toBeDisabled()
      await shoot("form")
      await form.getByRole("button", { name: "Cancel" }).click()
      await expect(form).toHaveCount(0)
      // Opening it sent nothing: no page was written.
      expect(existsSync(`${memoryDir}/user.md`)).toBe(false)
    })
  } finally {
    if (existsSync(aside)) {
      rmSync(memoryDir, { recursive: true, force: true })
      renameSync(aside, memoryDir)
    }
    restore(prefs, prefsBefore)
    restore(user, userBefore)
  }
}
