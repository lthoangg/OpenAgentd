// Vim mode: the switch in Settings → Keyboard shortcuts (desktop only), the
// leader key setting beside it, bare keys that never type and show the quiet
// i strip, i putting focus in the composer, j/k/gg/G reading the transcript,
// the next-keys strip opening on a prefix (leader, g, w), opening a group
// key's level, Backspace going up and Esc ending it, Space leading off
// controls while a focused button keeps Space, the sheet's Vim mode group
// built from the one key table, and the same table in the sidebar, file and
// diff viewers, canvas tab strip, preview page and terminal. A phone never
// shows the switch.
// Feature notes: ../../features/vim-mode.md
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"

import { seedChat } from "../seed-chat.mjs"

const SHOTS = process.env.STAGE_SHOTS

export default async function vimMode({ page, expect, step, open, phone, sandbox, run, demo, seedSession, send, openInReviewPanel, sessionId, newSessionInDemo }) {
  const settings = page.getByRole("dialog", { name: "Settings" })
  const vimSwitch = page.getByRole("switch", { name: "Vim keybindings" })
  const transcript = page.getByLabel("Transcript", { exact: true })
  const input = page.getByRole("textbox", { name: "Message input" })
  const hint = page.getByText("Press i to write")
  const nextKeys = page.getByRole("status", { name: "Next keys" })
  const stripRows = () => nextKeys.locator("[data-vim-next-key]").evaluateAll((els) => els.map((el) => el.getAttribute("data-vim-next-key")))
  const scrollTop = () => transcript.evaluate((el) => el.scrollTop)
  const fromEnd = () => transcript.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
  const windowRows = () => transcript.locator("[data-window-row]").evaluateAll((els) => els.map((el) => el.getAttribute("data-window-row")))
  // Home scrolls to the top of the drawn rows; the row window brings in
  // earlier ones a frame later and holds the view, so let it redraw before
  // the second g g that reaches the very first turn.
  const goFirst = async () => {
    const before = JSON.stringify(await windowRows())
    await page.keyboard.press("g")
    await page.keyboard.press("g")
    await expect.poll(async () => JSON.stringify(await windowRows())).not.toBe(before)
    await page.keyboard.press("g")
    await page.keyboard.press("g")
    await expect.poll(scrollTop).toBe(0)
    await expect(transcript.getByText(/First turn /)).toBeAttached()
  }
  const shot = async (name) => {
    if (!SHOTS) return
    mkdirSync(`${SHOTS}/vim-mode`, { recursive: true })
    await page.screenshot({ path: `${SHOTS}/vim-mode/${name}-${phone ? "phone" : "desktop"}.png` })
  }
  const id = seedChat(sandbox, { title: `Vim mode ${run}`, mark: run, turns: 40 })

  const openKeyboardSettings = async () => {
    await open("/")
    if (phone) {
      await page.getByRole("button", { name: "Settings", exact: true }).first().click()
      await page.getByRole("button", { name: /^Keyboard shortcuts/ }).first().click()
    } else {
      await page.getByRole("button", { name: "Settings", exact: true }).click()
      await settings.getByRole("searchbox", { name: "Search settings" }).fill("keyboard")
      await settings.getByRole("list", { name: "Search results" }).getByRole("button", { name: /^Keyboard shortcuts/ }).first().click()
    }
    await expect(page.getByRole("heading", { name: "Keyboard shortcuts" }).first()).toBeAttached()
  }

  await step("the Vim mode switch is offered on a desktop and never on a phone", async () => {
    await openKeyboardSettings()
    if (phone) {
      await expect(vimSwitch).toHaveCount(0)
      return
    }
    await expect(vimSwitch).toBeVisible()
    await expect(vimSwitch).toHaveAttribute("aria-checked", "false")
    await expect(page.getByRole("button", { name: "Change the leader key" })).toHaveCount(0)
    await shot("settings-off")
    await vimSwitch.click()
    await expect(vimSwitch).toHaveAttribute("aria-checked", "true")
    await expect(page.getByRole("button", { name: "Change the leader key" })).toBeVisible()
    await shot("settings-on")
    await page.keyboard.press("Escape")
  })

  if (phone) return

  await step("the leader key is recorded beside the switch and drives the prefix and the strip", async () => {
    await openKeyboardSettings()
    const leaderRow = page.locator("li", { has: page.getByText("Leader key", { exact: true }) })
    const status = settings.getByRole("status")
    await expect(leaderRow.getByText("Space", { exact: true })).toBeVisible()
    const change = page.getByRole("button", { name: "Change the leader key" })
    await change.click()
    await expect(page.getByRole("button", { name: "Press the new key for the leader key" })).toBeFocused()
    await page.keyboard.press("j")
    await expect(status).toHaveText("That key is already used for Move down. Press another, or Escape to cancel.")
    await page.keyboard.press("Escape")
    await expect(change).toBeVisible()
    await change.click()
    await page.keyboard.press(",")
    await expect(leaderRow.getByText(",", { exact: true })).toBeVisible()
    await expect(status).toHaveText("Leader key: ,")
    await page.keyboard.press("Escape")
    // The recorded leader persists on this device across a reload and opens the strip.
    await open("/")
    await expect.poll(async () => {
      await page.keyboard.press(",")
      return nextKeys.count()
    }, { timeout: 5000 }).toBeGreaterThan(0)
    await expect.poll(stripRows).toContain("i")
    await page.keyboard.press("Escape")
    await expect(nextKeys).toHaveCount(0)
    await openKeyboardSettings()
    await page.getByRole("button", { name: "Change the leader key" }).click()
    await page.keyboard.press("Space")
    await expect(page.locator("li", { has: page.getByText("Leader key", { exact: true }) }).getByText("Space", { exact: true })).toBeVisible()
    await expect(settings.getByRole("status")).toHaveText("Leader key: Space")
    await page.keyboard.press("Escape")
  })

  await step("k reads back up the transcript and offers Jump to latest", async () => {
    await open(`/${id}`)
    const finalTurn = transcript.getByText(`Final turn ${run}`)
    await expect(finalTurn).toBeVisible()
    // The composer holds focus on open, so click the reading surface first:
    // a bare j or k in a field keeps typing.
    await finalTurn.click()
    await expect(input).not.toBeFocused()
    // Reading up moves the view away from the live end; absolute scrollTop can
    // rise if content lands above while reading, so measure the end distance.
    const before = await fromEnd()
    await page.keyboard.press("k")
    await expect.poll(fromEnd).toBeGreaterThan(before + 40)
    await expect(page.getByRole("button", { name: /^Jump to latest/ }).first()).toBeVisible()
  })

  await step("j scrolls the transcript down again, three lines at a time", async () => {
    const before = await fromEnd()
    await page.keyboard.press("j")
    await expect.poll(fromEnd).toBeLessThan(before)
  })

  await step("Ctrl+d and Ctrl+u do not scroll or type, z is swallowed, and PageUp and PageDown stay native", async () => {
    await transcript.getByText(`Final turn ${run}`).click()
    await expect(input).not.toBeFocused()
    await page.keyboard.press("Shift+G")
    await expect.poll(fromEnd).toBeLessThanOrEqual(1)
    const atEnd = await scrollTop()
    // On Linux Ctrl+D is also the app's Mod+D canvas toggle, so pair it to
    // return the canvas while still checking the transcript does not scroll.
    await page.keyboard.press("Control+d")
    expect(await scrollTop()).toBe(atEnd)
    await page.keyboard.press("Control+d")
    expect(await scrollTop()).toBe(atEnd)
    // Closing the canvas returns focus to the composer by the app's own focus
    // rule; click the reading area again so the next keys test the Vim gate.
    await transcript.getByText(`Final turn ${run}`).click()
    await expect(input).not.toBeFocused()
    const afterD = await scrollTop()
    await page.keyboard.press("Control+u")
    expect(await scrollTop()).toBe(afterD)
    await page.keyboard.press("z")
    expect(await scrollTop()).toBe(afterD)
    await expect(input).toHaveValue("")
    await expect(hint).toBeVisible()
    const prevented = await page.evaluate(() => {
      const target = document.activeElement ?? document.body
      const keys = [["u", true], ["PageUp", false], ["PageDown", false]]
      return keys.map(([key, ctrlKey]) => {
        const event = new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true })
        target.dispatchEvent(event)
        return event.defaultPrevented
      })
    })
    expect(prevented).toEqual([false, false, false])
  })

  await step("gg goes to the top and G to the bottom of the transcript", async () => {
    // The transcript draws a window of turns, and Home draws earlier ones as it
    // reaches the edge; the second gg reaches the very first turn, as Home does.
    await goFirst()
    await expect.poll(fromEnd).toBeGreaterThan(1000)
    await page.keyboard.press("Shift+G")
    await expect.poll(fromEnd).toBeLessThanOrEqual(1)
  })

  await step("a prefix opens the next-keys strip, Backspace goes up a level and Esc ends it", async () => {
    const gKeys = ["g", "t", "T", "1", "2", "3", "4", "5", "6", "7", "8", "9"]
    // From the bottom the first g g reveals the window's earlier turns and
    // holds the view, so a second g g reaches the very first turn.
    await goFirst()
    await page.keyboard.press("g")
    await expect(nextKeys).toBeVisible()
    await expect.poll(stripRows).toEqual(gKeys)
    await expect(nextKeys.getByText("Go to the first item", { exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(nextKeys).toHaveCount(0)
    await expect.poll(scrollTop).toBe(0)
    // Space opens the leader wait and the top level of the key table, and no
    // longer pages the transcript.
    await page.keyboard.press("Space")
    await expect(nextKeys).toBeVisible()
    const topRows = await stripRows()
    expect(topRows).toContain("g")
    expect(topRows).toContain("w")
    expect(topRows).toContain("i")
    await expect.poll(scrollTop).toBe(0)
    await shot("leader-strip")
    // A group key opens its next level; Backspace goes back up to the top.
    await page.keyboard.press("g")
    await expect.poll(stripRows).toEqual(gKeys)
    await expect(nextKeys.getByText("Go to the first item", { exact: true })).toBeVisible()
    await page.keyboard.press("Backspace")
    await expect.poll(stripRows).toEqual(topRows)
    await page.keyboard.press("Escape")
    await expect(nextKeys).toHaveCount(0)
    // A key the strip does not list ends the wait and acts as itself.
    await page.keyboard.press("Space")
    await expect(nextKeys).toBeVisible()
    await page.keyboard.press("j")
    await expect.poll(scrollTop).toBeGreaterThan(0)
    await expect(nextKeys).toHaveCount(0)
  })

  await step("a bare letter never types: the quiet strip names i, which puts focus in the composer", async () => {
    // g g left the view at the top, where the first turn is on screen.
    await transcript.getByText(/First turn /).click()
    await expect(input).not.toBeFocused()
    await expect(input).toHaveValue("")
    await page.keyboard.press("h")
    await expect(input).toHaveValue("")
    // x has no entry in the table: nothing moves, nothing types, i is offered.
    await page.keyboard.press("x")
    await expect(input).toHaveValue("")
    await expect(hint).toBeVisible()
    await page.keyboard.press("?")
    await page.keyboard.press("7")
    await expect(input).toHaveValue("")
    await expect(hint).toBeVisible()
    await shot("write-strip")
    await page.keyboard.press("i")
    await expect(input).toBeFocused()
    await expect(hint).toHaveCount(0)
    // A real text field still keeps every key.
    await page.keyboard.type("h")
    await expect(input).toHaveValue("h")
    await page.keyboard.press("Backspace")
    await expect(input).toHaveValue("")
  })

  await step("Space presses a focused button while the leader still waits off controls", async () => {
    const jump = page.getByRole("button", { name: /^Jump to latest/ }).first()
    await expect(jump).toBeVisible()
    await jump.focus()
    await expect(jump).toBeFocused()
    await page.keyboard.press("Space")
    await expect.poll(fromEnd).toBeLessThanOrEqual(1)
    await expect(hint).toHaveCount(0)
  })

  await step("the shortcuts sheet lists the mode's keys from the one key table", async () => {
    await transcript.getByText(`Final turn ${run}`).click()
    await page.keyboard.press("ControlOrMeta+/")
    const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" })
    await expect(sheet.getByRole("heading", { name: "Vim keybindings", exact: true })).toBeVisible()
    await expect(sheet.getByText("Go to the first item", { exact: true })).toBeVisible()
    await expect(sheet.getByText("Go to the last item", { exact: true })).toBeVisible()
    await expect(sheet.getByText("Go to the previous session", { exact: true })).toBeVisible()
    await expect(sheet.getByText("Go to the next canvas tab", { exact: true })).toBeVisible()
    await expect(sheet.getByText("Open the last canvas tab", { exact: true })).toBeVisible()
    await expect(sheet.getByText("Write a message", { exact: true })).toBeVisible()
    await expect(sheet.getByText("Leader key", { exact: true })).toBeVisible()
    await expect(sheet.getByText("Scroll the area in front three lines")).toHaveCount(0)
    await sheet.getByRole("heading", { name: "Vim keybindings", exact: true }).scrollIntoViewIfNeeded()
    await shot("sheet")
    await page.keyboard.press("Escape")
    await expect(sheet).toHaveCount(0)
  })

  await step("the next-keys strip fits a phone width while Vim mode is on", async () => {
    await page.setViewportSize({ width: 402, height: 874 })
    await transcript.getByText(`Final turn ${run}`).click()
    await page.keyboard.press("Space")
    await expect(nextKeys).toBeVisible()
    const box = await nextKeys.boundingBox()
    expect(box).not.toBeNull()
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(402)
    expect(box.y + box.height).toBeLessThanOrEqual(874)
    await shot("leader-strip-phone-width")
    await page.keyboard.press("Escape")
    await expect(nextKeys).toHaveCount(0)
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  // Reach the other areas with the same table. These run only on a desktop:
  // a phone has no Vim mode switch and returns above.
  const sidebarOne = `Sidebar one ${run}`
  const sidebarTwo = `Sidebar two ${run}`
  const sidebarOneId = await seedSession(sidebarOne)
  const sidebarTwoId = await seedSession(sidebarTwo)
  const longFile = `vim-long-${run}.ts`
  const diffFile = `vim-diff-${run}.ts`
  const previewFile = `vim-preview-${run}.html`
  const git = (...args) => execFileSync("git", ["-C", demo, ...args]).toString()
  writeFileSync(`${demo}/${longFile}`, Array.from({ length: 500 }, (_, i) => `export const vimLong${i} = ${i} // ${run}`).join("\n") + "\n")
  writeFileSync(`${demo}/${diffFile}`, Array.from({ length: 20 }, (_, i) => `export const vimDiff${i} = ${i} // ${run}`).join("\n") + "\n")
  git("add", longFile, diffFile)
  git("-c", "user.name=drive", "-c", "user.email=drive@example.test", "commit", "-qm", `add vim reach files ${run}`)
  writeFileSync(`${demo}/${diffFile}`, Array.from({ length: 300 }, (_, i) => `export const vimDiff${i} = ${i * 2} // ${run}`).join("\n") + "\n")
  writeFileSync(`${demo}/${previewFile}`, `<!doctype html><html><head><meta charset="utf-8"><title>Vim preview ${run}</title><style>html,body{margin:0}body{font:16px/24px sans-serif}#tall{height:4000px;padding:16px}#field{display:block;margin:16px;width:240px}#claimed{display:inline-block;margin:16px;padding:4px 8px}</style></head><body><h1>Preview ${run}</h1><div id="tall">A tall page for Vim scrolling ${run}.</div><input id="field" aria-label="Preview field"><div id="claimed" tabindex="0" role="button">Claimed</div><script>document.getElementById("claimed").addEventListener("keydown", function (event) { if (event.key === "j") { event.preventDefault(); this.textContent = "Claimed j ${run}"; } });</script></body></html>\n`)

  await step("the sidebar walks rows with j and k, climbs and folds with h, enters with l, and Enter opens the row", async () => {
    await open(`/${id}`)
    const list = page.getByRole("complementary").first()
    const header = list.getByRole("button", { name: "Open workspace demo", exact: true })
    const collapse = list.getByRole("button", { name: "Collapse workspace demo", exact: true })
    const expand = list.getByRole("button", { name: "Expand workspace demo", exact: true })
    await expect(header).toBeVisible()
    if (await expand.isVisible()) await expand.click()
    await expect(collapse).toBeVisible()
    await header.focus()
    await expect(header).toBeFocused()
    // h folds an open workspace and l opens it again, like Left and Right.
    await page.keyboard.press("h")
    await expect(header).toHaveAttribute("aria-description", "Collapsed")
    await page.keyboard.press("l")
    await expect(header).toHaveAttribute("aria-description", "Expanded")
    // l on the open workspace steps into its first session row.
    await page.keyboard.press("l")
    await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute("data-sidebar-session") ?? false)).toBe(true)
    const firstText = await page.evaluate(() => document.activeElement?.textContent ?? "")
    await page.keyboard.press("j")
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).not.toBe(firstText)
    await page.keyboard.press("k")
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toBe(firstText)
    // h climbs from a session row to its workspace heading.
    await page.keyboard.press("h")
    await expect(header).toBeFocused()
    // Walk to the second seeded row and open it with Enter.
    await page.keyboard.press("j")
    await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute("data-sidebar-session") ?? false)).toBe(true)
    for (let i = 0; i < 12; i++) {
      const text = await page.evaluate(() => document.activeElement?.textContent ?? "")
      if (text.includes(sidebarTwo)) break
      await page.keyboard.press("j")
    }
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? "")).toContain(sidebarTwo)
    await page.keyboard.press("Enter")
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): ${sidebarTwo}`)).toBeVisible()
    expect(sessionId()).toBe(sidebarTwoId)
    // The sibling seeded row is also a session; keep its id checked so both seeds prove their turn.
    expect(sidebarOneId).not.toBe(sidebarTwoId)
  })

  await step("H and L step sessions through the session switcher from the transcript", async () => {
    await open(`/${sidebarTwoId}`)
    const reading = page.getByLabel("Transcript").getByText(`Stub reply (chat): ${sidebarTwo}`)
    await expect(reading).toBeVisible()
    await reading.click()
    await expect(input).not.toBeFocused()
    const startId = sessionId()
    await page.keyboard.press("Shift+H")
    await expect.poll(() => sessionId()).not.toBe(startId)
    await expect(reading).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-focus-region") ?? "")).toBe("transcript")
    // The step returns focus to the reading area, so the opposite key steps
    // back without a click and the composer stays empty.
    await page.keyboard.press("Shift+L")
    await expect.poll(() => sessionId()).toBe(startId)
    await expect(reading).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-focus-region") ?? "")).toBe("transcript")
    await expect(input).toHaveValue("")
  })

  let viewerId = ""
  await step("file and diff viewers scroll on j and k, and g g and G reach their ends", async () => {
    // A fresh chat keeps the citation reply on the first screen, as viewers.mjs does.
    await newSessionInDemo()
    viewerId = sessionId() ?? ""
    await send(`Look at \`${longFile}:1\``)
    await page.getByRole("button", { name: `${longFile}:1`, exact: true }).click()
    const canvas = page.getByRole("complementary", { name: "Canvas" })
    await expect(canvas.getByRole("button", { name: "Add comment for line 1" })).toBeVisible()
    const fileScroller = canvas.locator('[data-scroll-capture="true"]').first()
    await fileScroller.focus()
    await expect(fileScroller).toBeFocused()
    const fileTop = () => fileScroller.evaluate((el) => el.scrollTop)
    const fileBefore = await fileTop()
    await page.keyboard.press("j")
    await expect.poll(fileTop).toBeGreaterThan(fileBefore)
    await page.keyboard.press("k")
    await expect.poll(fileTop).toBe(fileBefore)
    await page.keyboard.press("g")
    await page.keyboard.press("g")
    await expect.poll(fileTop).toBe(0)
    await page.keyboard.press("Shift+G")
    await expect.poll(fileTop).toBeGreaterThan(100)
    await page.keyboard.press("k")
    await expect.poll(fileTop).toBeLessThan(await fileScroller.evaluate((el) => el.scrollHeight - el.clientHeight))

    const changes = await openInReviewPanel("Changes", (p) => p.getByRole("region", { name: "Changes" }))
    await changes.getByRole("button", { name: `More actions for ${diffFile}` }).click()
    await page.getByRole("menu").getByRole("menuitem", { name: "Open diff in tab" }).click()
    const tab = page.getByRole("complementary", { name: "Canvas" })
    await expect(tab.getByRole("button", { name: "Find in diff" })).toBeVisible()
    const diffScroller = tab.locator('[data-scroll-view]').first()
    await diffScroller.focus()
    await expect(diffScroller).toBeFocused()
    const diffTop = () => diffScroller.evaluate((el) => el.scrollTop)
    const diffBefore = await diffTop()
    await page.keyboard.press("j")
    await expect.poll(diffTop).toBeGreaterThan(diffBefore)
    await page.keyboard.press("k")
    await expect.poll(diffTop).toBe(diffBefore)
    await page.keyboard.press("g")
    await page.keyboard.press("g")
    await expect.poll(diffTop).toBe(0)
    await page.keyboard.press("Shift+G")
    await expect.poll(diffTop).toBeGreaterThan(100)
  })

  await step("the canvas tab strip takes h and l as previous and next tab, moving focus", async () => {
    const canvas = page.getByRole("complementary", { name: "Canvas" })
    const active = canvas.locator('button[aria-current="true"]').first()
    await expect(active).toBeVisible()
    const before = (await active.innerText()).trim()
    await active.focus()
    await expect(active).toBeFocused()
    await page.keyboard.press("h")
    const afterH = (await canvas.locator('button[aria-current="true"]').first().innerText()).trim()
    expect(afterH).not.toBe(before)
    await expect(canvas.locator('button[aria-current="true"]').first()).toBeFocused()
    await page.keyboard.press("l")
    await expect.poll(async () => (await canvas.locator('button[aria-current="true"]').first().innerText()).trim()).toBe(before)
    await expect(canvas.locator('button[aria-current="true"]').first()).toBeFocused()
  })

  await step("the preview page forwards unhandled bare keys, keeps keys in a field and keeps its own j handler", async () => {
    await open(`/${viewerId}`)
    await send(`drive:preview {"action": "open", "path": "${previewFile}"}`)
    await expect(page.locator("p").filter({ hasText: /^Stub \(chat\): the tool finished\.$/ })).toBeVisible()
    const frame = page.frameLocator(`iframe[title="Preview page of ${previewFile}"]`)
    const previewHeading = frame.getByRole("heading", { name: `Preview ${run}` })
    await expect(previewHeading).toBeVisible()
    const frameBody = frame.locator("body")
    const frameScroll = () => frameBody.evaluate(() => window.scrollY)
    // Focus the page by its heading (clicking body would target its middle).
    await previewHeading.click()
    const start = await frameScroll()
    await page.keyboard.press("j")
    await expect.poll(frameScroll).toBeGreaterThan(start)
    await page.keyboard.press("k")
    await expect.poll(frameScroll).toBe(start)
    await page.keyboard.press("Shift+G")
    await expect.poll(frameScroll).toBeGreaterThan(1000)
    await page.keyboard.press("g")
    await page.keyboard.press("g")
    await expect.poll(frameScroll).toBe(0)
    // x has no table entry: it is swallowed and offers i, never typing.
    await page.keyboard.press("x")
    await expect(hint).toBeVisible()
    await expect(input).toHaveValue("")
    await page.keyboard.press("i")
    await expect(input).toBeFocused()
    await expect(hint).toHaveCount(0)
    // A field in the page keeps every key, and the composer stays empty.
    const field = frame.getByRole("textbox", { name: "Preview field" })
    await field.click()
    await page.keyboard.type("jhx")
    await expect(field).toHaveValue("jhx")
    await expect(input).toHaveValue("")
    await expect(hint).toHaveCount(0)
    // A page that handles j itself keeps it: no host scroll and no strip.
    const claimed = frame.getByText("Claimed", { exact: true })
    await claimed.click()
    const beforeClaim = await frameScroll()
    await page.keyboard.press("j")
    await expect(frame.getByText(`Claimed j ${run}`, { exact: true })).toBeVisible()
    expect(await frameScroll()).toBe(beforeClaim)
  })

  await step("the canvas tab strip takes gt and gT, g1 to g9, and g g and G", async () => {
    const canvas = page.getByRole("complementary", { name: "Canvas" })
    // The reload in the preview step left only the preview tab; send a prompt
    // whose citation opens a file preview tab, and open a diff tab too, so the
    // strip has several tabs to step through.
    await send(`Look at \`${longFile}:1\``)
    await page.getByRole("button", { name: `${longFile}:1`, exact: true }).last().click()
    const changes = await openInReviewPanel("Changes", (p) => p.getByRole("region", { name: "Changes" }))
    await changes.getByRole("button", { name: `More actions for ${diffFile}` }).click()
    await page.getByRole("menu").getByRole("menuitem", { name: "Open diff in tab" }).click()
    await expect(canvas.getByRole("button", { name: "Find in diff" })).toBeVisible()
    const tabs = canvas.locator("[data-dock-tab]")
    const tabCount = await tabs.count()
    expect(tabCount).toBeGreaterThanOrEqual(3)
    const active = () => canvas.locator('button[aria-current="true"]').first()
    const activeId = () => active().evaluate((el) => el.closest("[data-dock-tab]")?.getAttribute("data-dock-tab") ?? null)
    const tabButton = (index) => tabs.nth(index).locator("button").first()
    await active().focus()
    await expect(active()).toBeFocused()
    const before = await activeId()
    await page.keyboard.press("g")
    await page.keyboard.press("t")
    await expect.poll(activeId).not.toBe(before)
    await expect(active()).toBeFocused()
    await page.keyboard.press("g")
    await page.keyboard.press("Shift+T")
    await expect.poll(activeId).toBe(before)
    await expect(active()).toBeFocused()
    for (let slot = 1; slot <= Math.min(tabCount, 8); slot++) {
      await page.keyboard.press("g")
      await page.keyboard.press(String(slot))
      const expectedId = await tabs.nth(slot - 1).getAttribute("data-dock-tab")
      await expect.poll(activeId).toBe(expectedId)
      await expect(tabButton(slot - 1)).toBeFocused()
    }
    await page.keyboard.press("g")
    await page.keyboard.press("9")
    const lastId = await tabs.nth(tabCount - 1).getAttribute("data-dock-tab")
    await expect.poll(activeId).toBe(lastId)
    await expect(tabButton(tabCount - 1)).toBeFocused()
    await page.keyboard.press("g")
    await page.keyboard.press("g")
    const firstId = await tabs.nth(0).getAttribute("data-dock-tab")
    await expect.poll(activeId).toBe(firstId)
    await expect(tabButton(0)).toBeFocused()
    await page.keyboard.press("Shift+G")
    await expect.poll(activeId).toBe(lastId)
    await expect(tabButton(tabCount - 1)).toBeFocused()
  })

  await step("the terminal keeps every key for its shell and F6 still leaves it", async () => {
    await open(`/${viewerId}`)
    await expect(input).toBeVisible()
    await input.click()
    await page.keyboard.press("ControlOrMeta+k")
    const palette = page.getByRole("dialog", { name: "Command palette" })
    await expect(palette.getByRole("textbox")).toBeFocused()
    await page.keyboard.type("Open Terminal")
    await palette.getByRole("button", { name: /^Open Terminal/ }).click()
    await expect(palette).toHaveCount(0)
    const panel = page.getByRole("complementary", { name: "Canvas" })
    const terminalInput = panel.getByRole("textbox", { name: "Terminal input" })
    await expect(terminalInput).toBeVisible()
    await terminalInput.focus()
    await expect(terminalInput).toBeFocused()
    await page.keyboard.press("Control+u")
    await page.keyboard.type(`echo jkh-${run}`)
    await page.keyboard.press("Enter")
    await expect(panel.locator(".xterm-rows")).toContainText(`jkh-${run}`)
    await expect(input).toHaveValue("")
    await page.keyboard.press("F6")
    await expect.poll(() => page.evaluate(() => document.activeElement?.closest("[data-focus-region]")?.getAttribute("data-focus-region") ?? "")).toBe("sidebar")
    await page.keyboard.press("Shift+F6")
    await expect(terminalInput).toBeFocused()
  })
}
