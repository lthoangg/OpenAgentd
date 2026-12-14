// The phone's levels (redesign 6.1, gallery page 5): Computers › Chats ›
// Chat. The Chats screen is titled by the computer, has Settings and ✎ top
// right and no bottom toolbar; Automations and Usage close the list. At
// desktop width the stage sidebar keeps its foot. Screens also go to
// STAGE_SHOTS/6.1 in both themes.
// Feature notes: ../../features/phone-nav.md
import { mkdirSync } from "node:fs"

const SHOTS = process.env.STAGE_SHOTS

export default async function phoneNav({ page, expect, step, open, phone, newSessionInDemo, send, run, api }) {
  const width = phone ? 390 : 1440
  if (phone) await page.setViewportSize({ width: 390, height: 844 })
  const shot = async (name) => {
    if (!SHOTS) return
    mkdirSync(`${SHOTS}/6.1`, { recursive: true })
    for (const theme of ["dark", "light"]) {
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(250)
      await page.screenshot({ path: `${SHOTS}/6.1/${name}-${width}-${theme}.png` })
    }
    await page.emulateMedia({ colorScheme: null })
  }

  if (!phone) {
    await step("the desktop sidebar keeps its foot, and no phone list end", async () => {
      await open("/")
      await expect(page.getByRole("button", { name: /Change computer$/ })).toBeVisible()
      await expect(page.locator("[data-sessions-page-end]")).toHaveCount(0)
    })
    return
  }

  // Only on a fresh server: once any journey has made a chat, the list has one.
  if ((await api("GET", "/agent/sessions?limit=1")).data.length === 0) {
    await step("with no sessions anywhere, Sessions has one hint line and the floating New session button, no heading or button of its own", async () => {
      await open("/")
      await expect(page.getByText("No sessions yet. Use the button below to start one.")).toBeVisible()
      await expect(page.getByRole("button", { name: "Start a session" })).toHaveCount(0)
      await expect(page.getByRole("heading", { name: "Workspaces" })).toHaveCount(0)
      await expect(page.getByRole("button", { name: "View options" })).toHaveCount(0)
      await expect(page.locator("[data-sessions-new-float]").getByRole("button", { name: "New session" })).toBeVisible()
      await shot("chats-empty")
    })
  }

  await step("a chat in demo, so the list has a project", async () => {
    await newSessionInDemo()
    await send(`Phone nav ${run}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): Phone nav ${run}`)).toBeVisible()
  })

  await step("‹ Sessions goes up to the Sessions screen: the computer's name, Search and Settings top right, New session floating bottom right, no toolbar", async () => {
    await page.getByRole("button", { name: "Back to Sessions" }).click()
    const bar = page.locator("[data-sessions-page-bar]")
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
    await expect(bar.getByRole("button", { name: "Search sessions" })).toBeVisible()
    await expect(bar.getByRole("button", { name: "Settings" })).toBeVisible()
    await expect(bar.getByRole("button", { name: "New session" })).toHaveCount(0)
    // New session floats in the lower right, under the thumb.
    const fab = page.locator("[data-sessions-new-float]").getByRole("button", { name: "New session" })
    await expect(fab).toBeVisible()
    const box = await fab.boundingBox()
    const viewport = page.viewportSize()
    expect(box.x + box.width).toBeGreaterThan(viewport.width - 40)
    expect(box.y).toBeGreaterThan(viewport.height * 0.75)
    await expect(page.getByRole("toolbar")).toHaveCount(0)
    await expect(page.getByRole("button", { name: /^Theme:/ })).toHaveCount(0)
    // Only projects that have chats: demo shows, no empty project row.
    await expect(page.getByRole("heading", { name: "Actions for demo" })).toBeVisible()
    await expect(page.getByText("No sessions yet").filter({ visible: true })).toHaveCount(0)
    await shot("chats")
  })

  await step("a fresh load of Sessions holds its sections behind one placeholder: the list does not shift as they arrive", async () => {
    await page.addInitScript(() => {
      window.__listShift = 0
      new PerformanceObserver((entries) => {
        for (const entry of entries.getEntries()) {
          const inList = entry.sources.some((source) => source.node?.closest?.("[data-sidebar-scroller]")?.querySelector("[data-sessions-page-header]"))
          // A fresh load: the tap that came before it is no excuse (``hadRecentInput``).
          if (inList) window.__listShift += entry.value
        }
      }).observe({ type: "layout-shift", buffered: true })
    })
    await open("/")
    await expect(page.getByRole("heading", { name: "Actions for demo" })).toBeVisible()
    await page.waitForTimeout(500)
    expect(await page.evaluate(() => window.__listShift)).toBeLessThan(0.005)
  })

  await step("the list ends with Automations and Usage, each with one line", async () => {
    const end = page.locator("[data-sessions-page-end]")
    await end.scrollIntoViewIfNeeded()
    await expect(end.getByRole("heading", { name: /^On / })).toBeVisible()
    await expect(end.getByRole("button", { name: /^Automations\./ })).toBeVisible()
    await expect(end.getByRole("button", { name: /^Usage\./ })).toBeVisible()
    await shot("list-end")
    await end.getByRole("button", { name: /^Usage\./ }).click()
    await expect(page.getByRole("dialog", { name: "Usage" })).toBeVisible()
    await page.keyboard.press("Escape")
  })

  await step("a new session's bar says New session alone, and its chip says Chat", async () => {
    await page.locator("[data-sessions-new-float]").getByRole("button", { name: "New session" }).click()
    await expect(page.locator("[data-phone-nav-title]").filter({ hasText: "New session" })).toHaveText("New session")
    await expect(page.getByRole("button", { name: "Workspace: Chat. Change workspace" })).toHaveText("Chat")
  })

  await step("picking a Git repository makes the chip read Repo: <name>, with no \"on <computer>\" while one computer is known", async () => {
    await page.getByRole("button", { name: "Workspace: Chat. Change workspace" }).click()
    await page.getByRole("option", { name: "demo", exact: true }).click()
    await expect(page.getByRole("button", { name: /^Repo: demo\. Change workspace$/ })).toBeVisible()
    await expect(page.locator("[data-phone-nav-title]").filter({ hasText: "New session" })).toHaveText("New session")
    await expect(page.getByText(/^on (this|[A-Z])/)).toHaveCount(0)
  })

  await step("‹ Sessions returns from the draft", async () => {
    await page.getByRole("button", { name: "Back to Sessions" }).click()
    await expect(page.locator("[data-sessions-page-bar]")).toBeVisible()
  })

  await step("Settings opens from the top right", async () => {
    await page.locator("[data-sessions-page-bar]").getByRole("button", { name: "Settings" }).click()
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible()
    await page.getByRole("button", { name: "Done" }).click()
  })

  await step("‹ Computers goes down to the computers", async () => {
    const back = page.getByRole("button", { name: "Back to Computers" })
    await back.tap()
    await expect(page.getByRole("heading", { name: "Computers" }).first()).toBeVisible()
    // The computer in use, alone in "Connected to", goes back to its chats.
    const connected = page.getByRole("group", { name: "Connected to" })
    await expect(connected.locator("[data-server-row]")).toHaveCount(1)
    await expect(connected.getByRole("button", { name: /^Open sessions on / })).toBeVisible()
    await expect(page.locator("[data-computers-actions]").getByRole("button", { name: "Add by address" })).toBeVisible()
    await shot("computers")
  })
}
