// ⌘J (redesign 5.5): the next chat in Needs you, from any project, landing
// on its question; pressed again it moves on. Two chats in demo ask for a
// key (a question pinned in the composer's place). Screens also go to
// STAGE_SHOTS/5.5 in both themes.
// Feature notes: ../../features/next-needs-you.md
import { mkdirSync } from "node:fs"

const SHOTS = process.env.STAGE_SHOTS

export default async function nextNeedsYou({ page, expect, step, newSessionInDemo, send, run, phone, open, api, sessionId }) {
  const width = phone ? 390 : 1440
  if (phone) await page.setViewportSize({ width: 390, height: 844 })
  const shot = async (name) => {
    if (!SHOTS) return
    mkdirSync(`${SHOTS}/5.5`, { recursive: true })
    for (const theme of ["dark", "light"]) {
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(250)
      await page.screenshot({ path: `${SHOTS}/5.5/${name}-${width}-${theme}.png` })
    }
    await page.emulateMedia({ colorScheme: null })
  }
  const ask = (which) => ({ questions: [{ question: `Chat ${which} ${run} needs an answer.`, header: "Answer" }] })
  const ids = []
  // The chats waiting on the user (the server's active list; Needs you shows these).
  // The order through many of them, across projects, is the unit test's.
  const waitingIds = async () => {
    const page1 = await api("GET", "/agent/sessions?active=true&limit=100")
    return (page1.data ?? []).filter((s) => s.needs_input).map((s) => s.id)
  }
  const jump = () => page.keyboard.press("ControlOrMeta+j")
  const pinnedFocused = () => page.evaluate(() => Boolean(document.activeElement?.closest("[data-question-pinned]")))

  await step("two chats wait on a question", async () => {
    for (const which of ["A", "B"]) {
      await newSessionInDemo()
      await send(`drive:ask_human ${JSON.stringify(ask(which))}`)
      await expect(page.getByText(`Chat ${which} ${run} needs an answer.`, { exact: true })).toBeVisible()
      ids.push(sessionId())
    }
    const waiting = await waitingIds()
    for (const id of ids) expect(waiting).toContain(id)
  })

  if (phone) {
    await step("on a phone, Sessions lists each waiting chat once, under Needs you, and its workspace heading carries no count", async () => {
      await open("/")
      const needsYou = page.getByRole("region", { name: "Needs you" })
      await expect(needsYou).toBeVisible()
      await expect(needsYou.getByRole("listitem")).toHaveCount(2)
      // Their titles are the prompts: the workspace's latest rows skip them.
      await expect(page.locator("[data-workspace-card]").getByText(/^drive:ask_human/)).toHaveCount(0)
      await expect(page.getByRole("heading", { name: "Actions for demo" }).locator("[data-workspace-status]")).toHaveCount(0)
    })
  }

  await step("⌘J opens the next chat that needs you, on its question", async () => {
    await open("/")
    const waiting = await waitingIds()
    // A desktop `/` may reopen the last chat: press once the window has settled on a page.
    await expect.poll(async () => { const at = page.url(); await page.waitForTimeout(400); return at === page.url() }).toBe(true)
    await expect(page.getByRole("button", { name: "Settings", exact: true }).first()).toBeAttached()
    const before = sessionId()
    await jump()
    await expect.poll(() => sessionId() !== before && waiting.includes(sessionId())).toBe(true)
    await expect.poll(pinnedFocused).toBe(true)
    await shot("landed")
  })

  await step("⌘J again moves on to the next one", async () => {
    const waiting = await waitingIds()
    const first = sessionId()
    await jump()
    await expect.poll(() => sessionId() !== first && waiting.includes(sessionId())).toBe(true)
    await expect.poll(pinnedFocused).toBe(true)
  })
}
