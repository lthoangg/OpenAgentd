// The phone's levels (redesign 6.1, gallery page 5): Computers › Chats ›
// Chat. The Chats screen is titled by the computer, has Settings and ✎ top
// right and no bottom toolbar; Automations and Usage close the list. At
// desktop width the stage sidebar keeps its foot. Screens also go to
// STAGE_SHOTS/6.1 in both themes.
// Feature notes: ../../features/phone-nav.md
import { mkdirSync } from "node:fs"

const SHOTS = process.env.STAGE_SHOTS

export default async function phoneNav({ page, expect, step, open, phone, newSessionInDemo, send, run, api, swipe, openInReviewPanel }) {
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
      await expect(page.getByText("No sessions yet. Tap New session to start one.")).toBeVisible()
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

  await step("the whole title block opens Session info, its workspace line included", async () => {
    const title = page.locator("[data-session-info-trigger]")
    const box = await title.boundingBox()
    // Under the title's own line: the workspace line, 44px of tap in all.
    await page.touchscreen.tap(Math.round(box.x + 12), Math.round(box.y + box.height + 8))
    const info = page.getByRole("dialog", { name: "Session info" })
    await expect(info).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(info).toHaveCount(0)
  })

  await step("a swipe from the left edge inside a sheet stays in the sheet's chat: it never goes back behind it", async () => {
    await page.getByRole("button", { name: /^Model .*Change/ }).tap()
    const sheet = page.getByRole("dialog", { name: "Model and thinking" })
    await expect(sheet).toBeVisible()
    const box = await sheet.boundingBox()
    await swipe({ x: 6, y: Math.round(box.y + 80) }, { x: 330, y: Math.round(box.y + 84) })
    await page.waitForTimeout(600)
    await expect(page.getByRole("button", { name: "Back to Sessions" })).toBeVisible()
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): Phone nav ${run}`)).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(sheet).toHaveCount(0)
  })

  await step("the canvas goes back to the chat by the same left-edge swipe; a drag from the middle leaves it open", async () => {
    await page.getByRole("banner").getByRole("button", { name: "Canvas", exact: true }).tap()
    const canvas = page.getByRole("complementary", { name: "Canvas" })
    await expect(canvas.getByRole("button", { name: "Back to Session" })).toBeVisible()
    // A terminal an earlier journey left open keeps its own touch gestures.
    await openInReviewPanel("Changes", (panel) => panel.getByRole("region", { name: "Changes" }))
    await page.waitForTimeout(600)
    await swipe({ x: 140, y: 400 }, { x: 380, y: 404 })
    await page.waitForTimeout(600)
    await expect(canvas.getByRole("button", { name: "Back to Session" })).toBeInViewport()
    await swipe({ x: 6, y: 400 }, { x: 330, y: 404 })
    await page.waitForTimeout(800)
    await expect(canvas.getByRole("button", { name: "Back to Session" })).not.toBeInViewport()
    await expect(page.getByRole("button", { name: "Back to Sessions" })).toBeVisible()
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
    // Sessions is a page of the stack: the chat just left keeps no selected fill.
    await expect(page.locator("[data-sidebar-scroller] [aria-current=page]")).toHaveCount(0)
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

  await step("Settings opens from the top right, and a pushed page in it goes back by the left-edge swipe", async () => {
    await page.locator("[data-sessions-page-bar]").getByRole("button", { name: "Settings" }).click()
    const dialog = page.getByRole("dialog", { name: "Settings" })
    await expect(dialog).toBeVisible()
    await dialog.getByRole("button", { name: /^Appearance/ }).click()
    const back = dialog.getByRole("button", { name: "Back to Settings" })
    await expect(back).toBeInViewport()
    await swipe({ x: 6, y: 500 }, { x: 330, y: 504 })
    await expect(back).not.toBeInViewport()
    await page.getByRole("button", { name: "Done" }).click()
  })

  await step("‹ Computers goes down to the computers", async () => {
    const back = page.getByRole("button", { name: "Back to Computers" })
    await back.tap()
    await expect(page.getByRole("heading", { name: "Computers" }).first()).toBeVisible()
    // The computer in use, alone in "In use", goes back to its chats.
    const connected = page.getByRole("group", { name: "In use" })
    await expect(connected.locator("[data-server-row]")).toHaveCount(1)
    await expect(connected.getByRole("button", { name: /^Open sessions on / })).toBeVisible()
    await expect(page.locator("[data-computers-actions]").getByRole("button", { name: "Add by address" })).toBeVisible()
    // A tap uses a computer: no Use button to talk about. A browser lists only
    // the page's own server, and no empty Local servers group is left behind.
    await expect(page.getByText("Where your agents run. Tap one to use it.")).toBeVisible()
    await expect(page.getByText("Local server", { exact: true })).toHaveCount(0)
    await expect(page.locator('[data-computer-group="local"]')).toHaveCount(0)
    await shot("computers")
  })

  await step("a leftward drag in the middle of Computers stays there; only the right edge pulls Sessions in", async () => {
    await swipe({ x: 300, y: 500 }, { x: 40, y: 504 })
    await page.waitForTimeout(600)
    await expect(page.getByRole("heading", { name: "Computers" }).first()).toBeInViewport()
    await swipe({ x: 386, y: 500 }, { x: 60, y: 504 })
    await expect(page.getByRole("button", { name: "Back to Computers" })).toBeInViewport()
  })
}
