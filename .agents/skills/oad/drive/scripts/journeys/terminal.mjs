// Run a command in the terminal of a session's workspace; on a phone, drive
// the key bar, the drag that scrolls and the hold that selects.
// Feature notes: ../../features/terminal.md
import { existsSync } from "node:fs"

export default async function terminal({ page, expect, step, seedSession, open, openInReviewPanel, run, demo, phone, width }) {
  const id = await seedSession(`Terminal session ${run}`)
  const marker = `terminal-${run}-${Date.now()}.txt`

  // The chat-focus handoff: desktop only. A tablet counts as touch, and a
  // touched terminal never takes focus by itself (the soft keyboard would
  // rise); the canvas also covers the chat at 820px.
  if (!phone && width !== "tablet") {
    await step("open a terminal from the palette while in chat: typing goes to the shell", async () => {
      await open(`/${id}`)
      const input = page.getByRole("textbox", { name: "Message input" })
      await input.click()
      await expect(input).toBeFocused()
      await page.keyboard.press("ControlOrMeta+k")
      const palette = page.getByRole("dialog", { name: "Command palette" })
      await expect(palette.getByRole("combobox")).toBeFocused()
      await page.keyboard.type("Open Terminal")
      await palette.getByRole("option", { name: /^Open Terminal/ }).click()
      await expect(palette).toHaveCount(0)
      const shell = page.getByRole("complementary", { name: "Canvas" })
      await expect(shell.locator(".xterm-rows")).toBeVisible()
      // No click into the terminal: the keys go wherever focus landed.
      await expect(shell.getByRole("textbox", { name: "Terminal input" })).toBeFocused()
      await page.keyboard.type(`echo first-$((1+1))-${run}`)
      await page.keyboard.press("Enter")
      await expect(shell.locator(".xterm-rows")).toContainText(`first-2-${run}`)
      await expect(input).toHaveValue("")
      // Close it and the panel, so the steps below start as a user with no shell does.
      await shell.getByRole("button", { name: /^Close Terminal/ }).first().click()
      await expect(shell.locator(".xterm-rows")).toHaveCount(0)
      await page.getByRole("button", { name: "Canvas", exact: true }).click()
      await expect(shell).toBeHidden()
    })
  }

  // Last at each width: it changes the shell's last command and screen.
  async function reloadDuringFullScreenProgram() {
    await step("a reload during a full-screen program comes back to it, with the history behind it", async () => {
      const input = panel.getByRole("textbox", { name: "Terminal input" })
      await input.focus()
      await page.keyboard.press("Control+u")
      await page.keyboard.type(`echo before-$((1+1))-${run}`)
      await page.keyboard.press("Enter")
      await expect(panel.locator(".xterm-rows")).toContainText(`before-2-${run}`)
      // A full-screen program that prints more than the 2 MiB the server
      // keeps, so its switch to the alternate screen is no longer in it.
      await page.keyboard.type(
        `printf '\\033[?1049h'; head -c 2500000 /dev/zero | tr '\\0' y | fold -w 60; printf '\\033[H\\033[2JALT-%s' $((40+2)); read _; printf '\\033[?1049l'`,
      )
      await page.keyboard.press("Enter")
      await expect(panel.locator(".xterm-rows")).toContainText("ALT-42", { timeout: 30_000 })
      await page.reload()
      // Let the app load and bring back the panel it had open, so opening
      // the terminal does not race it.
      await page.getByRole("complementary", { name: "Canvas" }).waitFor({ timeout: 3000 }).catch(() => {})
      // The reattached terminal's "Terminal input" field does not exist
      // until xterm reopens — a window that outlasts a short wait under
      // load — so the surface is what this waits for and drives: the rows
      // prove the replay arrived, a click gives it the keys, and the checks
      // below prove they reach the program.
      panel = await openInReviewPanel("Terminal", (p) => p.locator(".xterm-rows"))
      await expect(panel.locator(".xterm-rows")).toContainText("ALT-42")
      // Leaving the program shows the shell as it was before it, not its output.
      await panel.locator(".xterm-screen").click()
      await page.keyboard.press("Enter")
      await expect(panel.locator(".xterm-rows")).toContainText(`before-2-${run}`)
      await expect(panel.locator(".xterm-rows")).not.toContainText("yyyyyyyy")
      // The prompt comes back right under the command (a few rows, however
      // it wraps), not on the bottom row.
      const rowsAfter = async () => (await panel.locator(".xterm-rows").innerText()).trimEnd().split(`before-2-${run}`).at(-1).split("\n").length
      await expect.poll(rowsAfter).toBeLessThan(8)
    })
  }

  let panel
  await step("open the terminal", async () => {
    await open(`/${id}`)
    panel = await openInReviewPanel("Terminal", (p) => p.getByRole("textbox", { name: "Terminal input" }))
    await expect(panel.locator(".xterm-rows")).toBeVisible()
    // The shell starts at the view's width: no stray "%" line (zsh's
    // partial-line mark, wrapped) above its first prompt.
    await expect(panel.locator(".xterm-rows > div").first()).not.toHaveText(/^\s*%\s*$/)
  })

  await step("a command prints its result", async () => {
    await panel.getByRole("textbox", { name: "Terminal input" }).focus()
    // The workspace's shell outlives a run: start from an empty prompt line
    // even if an earlier, failed run left text on it (Ctrl+U clears it).
    await page.keyboard.press("Control+u")
    // The shell computes 42, so the echoed command line alone cannot pass.
    await page.keyboard.type(`echo drive-$((40+2)) && touch ${marker}`)
    await page.keyboard.press("Enter")
    await expect(panel.locator(".xterm-rows")).toContainText("drive-42")
  })

  await step("it ran in the session's workspace", async () => {
    await expect.poll(() => existsSync(`${demo}/${marker}`)).toBe(true)
  })

  if (!phone) {
    await step("the last shell exits: the canvas closes and the chat keeps the keys", async () => {
      const input = page.getByRole("textbox", { name: "Message input" })
      await panel.getByRole("textbox", { name: "Terminal input" }).focus()
      await page.keyboard.type("sleep 1; exit")
      await page.keyboard.press("Enter")
      await input.click()
      await page.keyboard.type(`while-exit-${run} `)
      await expect(panel).toBeHidden()
      await expect(input).toBeFocused()
      await expect(input).toHaveValue(`while-exit-${run} `)
      await input.fill("")
    })

    await step("Ctrl+D closes the terminal but leaves Changes open", async () => {
      await openInReviewPanel("Changes", (p) => p.getByRole("region", { name: "Changes" }))
      panel = await openInReviewPanel("Terminal", (p) => p.getByRole("textbox", { name: "Terminal input" }))
      await panel.getByRole("textbox", { name: "Terminal input" }).focus()
      await page.keyboard.press("Control+d")
      await expect(panel.getByRole("textbox", { name: "Terminal input" })).toHaveCount(0)
      await expect(panel.getByRole("region", { name: "Changes" })).toBeVisible()
    })
    panel = await openInReviewPanel("Terminal", (p) => p.getByRole("textbox", { name: "Terminal input" }))
  }

  if (!phone) return reloadDuringFullScreenProgram()

  const rows = panel.locator(".xterm-rows")
  const keys = panel.getByRole("toolbar", { name: "Terminal keys" })
  const size = page.viewportSize()
  const rowsText = () => rows.innerText()
  const count = async (text) => (await rowsText()).split(text).length - 1
  // Fingers on the terminal, through the browser's touch input: each frame is
  // the touch points at that moment (none: lifted), then a pause in ms. One
  // CDP session for the journey, so a finger put down in one call can move or
  // lift in the next (a new session refuses a touch it did not start).
  const box = async () => (await panel.locator(".xterm-screen").boundingBox())
  let cdp = null
  let down = false
  async function fingers(frames) {
    cdp ??= await page.context().newCDPSession(page)
    for (const [points, wait = 0] of frames) {
      const type = points.length === 0 ? "touchEnd" : down ? "touchMove" : "touchStart"
      await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], i) => ({ x, y, id: i })) })
      down = points.length > 0
      if (wait) await page.waitForTimeout(wait)
    }
  }

  const PAGE_1 = ["Esc", "Tab", "Ctrl", "Send Ctrl+C (interrupt)", "Arrow left", "Arrow up", "Arrow down", "Arrow right", "Enter"]
  const PAGE_2 = ["Alt", "Shift+Tab", "|", "/", "~", "-", "Home", "End"]
  const KEYS = [...PAGE_1, ...PAGE_2, "More terminal actions"]
  const keyNames = () => keys.getByRole("button").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? el.textContent))
  /** The centre of a column's cell on the screen row whose text is exactly ``text``. */
  async function cellOf(text, col) {
    const b = await box()
    // xterm draws one div per screen row; the row is found by its text.
    const lines = await rows.locator(":scope > div").evaluateAll((els) => els.map((el) => el.textContent.trim()))
    const row = lines.findLastIndex((line) => line === text)
    expect(row).toBeGreaterThanOrEqual(0)
    const cellH = b.height / lines.length
    const cellW = await rows.locator(":scope > div").nth(row).evaluate((el) => {
      const r = document.createRange()
      r.selectNodeContents(el)
      return r.getBoundingClientRect().width / Math.max(1, el.textContent.length)
    })
    return [b.x + (col + 0.5) * cellW, b.y + (row + 0.5) * cellH]
  }
  const selectionBar = page.getByRole("toolbar", { name: "Selection" })

  await step("one key bar: two pages of keys, then ⋯ and the keyboard key, the same with the keyboard down", async () => {
    await expect.poll(keyNames).toEqual([...KEYS, "Show keyboard"])
    expect(await keys.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false)
    await expect(keys.getByRole("group", { name: "Keys, page 1 of 2" })).toBeInViewport()
  })

  await step("↑ then Enter from the bar runs the last command again", async () => {
    const before = await count("drive-42")
    await keys.getByRole("button", { name: "Arrow up" }).click()
    await keys.getByRole("button", { name: "Enter" }).click()
    await expect.poll(() => count("drive-42")).toBeGreaterThan(before)
  })

  await step("a quick second tap locks Ctrl, drawn with a bar under it", async () => {
    const ctrl = keys.getByRole("button", { name: /^Ctrl/ })
    await ctrl.click()
    await ctrl.click()
    await expect(ctrl).toHaveAccessibleName("Ctrl, locked")
  })

  await step("a tap turns the locked Ctrl off", async () => {
    const ctrl = keys.getByRole("button", { name: /^Ctrl/ })
    await ctrl.click()
    await expect(ctrl).toHaveAccessibleName("Ctrl")
    await expect(ctrl).toHaveAttribute("aria-pressed", "false")
  })

  await step("swipe the keys left: page 2's | key pipes a command", async () => {
    const input = panel.getByRole("textbox", { name: "Terminal input" })
    const page2 = keys.getByRole("group", { name: "Keys, page 2 of 2" })
    const strip = await keys.getByRole("group", { name: "Keys, page 1 of 2" }).boundingBox()
    const y = strip.y + strip.height / 2
    const frames = [[[[strip.x + strip.width - 20, y]], 16]]
    for (let x = strip.x + strip.width - 40; x > strip.x + 20; x -= 30) frames.push([[[x, y]], 16])
    frames.push([[]])
    await fingers(frames)
    await expect(page2).toBeInViewport({ ratio: 0.9 })
    await input.focus()
    await page.keyboard.type(`echo pipe-${run} `)
    await page2.getByRole("button", { name: "|", exact: true }).click()
    await page.keyboard.type(" tr a-z A-Z")
    await page.keyboard.press("Enter")
    await expect(rows).toContainText(`PIPE-${run.toUpperCase()}`)
  })

  await step("a drag down scrolls back through the output", async () => {
    await panel.getByRole("textbox", { name: "Terminal input" }).focus()
    await page.keyboard.type("seq 1 300")
    await page.keyboard.press("Enter")
    await expect(rows).toContainText("299")
    const b = await box()
    const x = b.x + b.width / 2
    const frames = [[[[x, b.y + 60]], 16]]
    for (let dy = 20; dy <= 400; dy += 20) frames.push([[[x, b.y + 60 + dy]], 16])
    frames.push([[]])
    await fingers(frames)
    await expect(rows).not.toContainText("299")
  })

  await step("hold a word: it is selected, with handles and a bar over it", async () => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
    await panel.getByRole("textbox", { name: "Terminal input" }).focus()
    await page.keyboard.press("Control+l")
    await page.keyboard.type(`echo word-$((40+2))-${run}`)
    await page.keyboard.press("Enter")
    await expect(rows).toContainText(`word-42-${run}\n`)
    await panel.getByRole("textbox", { name: "Terminal input" }).blur()
    const pt = await cellOf(`word-42-${run}`, 3)
    await fingers([[[pt], 800], [[]]])
    await expect(selectionBar.getByRole("button")).toHaveText(["Copy", "Paste", "Add to chat", ""])
  })

  await step("Copy copies exactly the word, and the bar goes", async () => {
    await selectionBar.getByRole("button", { name: "Copy" }).click()
    await expect(selectionBar).toHaveCount(0)
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`word-42-${run}`)
  })

  await step("hold, then drag left: the pad in the corner shows the way (finger still down)", async () => {
    const input = panel.getByRole("textbox", { name: "Terminal input" })
    await input.focus()
    await page.keyboard.type(`echo ${run}-abcdefghijklmnop`)
    await input.blur()
    const [x0] = await cellOf(`word-42-${run}`, 0)
    const [x1] = await cellOf(`word-42-${run}`, 1)
    const cellW = x1 - x0
    const b = await box()
    const from = [b.x + b.width / 2, b.y + b.height / 2]
    const frames = [[[from], 800]]
    for (let i = 1; i <= 6; i++) frames.push([[[from[0] - i * cellW - 1, from[1] + 2]], 40])
    await fingers(frames)
    await expect(page.getByTestId("terminal-steer-pad")).toHaveAttribute("data-direction", "left")
  })

  await step("lift: the pad goes, and a key typed now lands inside the word", async () => {
    const input = panel.getByRole("textbox", { name: "Terminal input" })
    await fingers([[[]]])
    await expect(page.getByTestId("terminal-steer-pad")).toHaveCount(0)
    await expect(selectionBar).toHaveCount(0)
    // Typed at the cursor: inside the word, not at its end.
    await input.focus()
    await page.keyboard.type("Q")
    await page.keyboard.press("Enter")
    await expect(rows).toContainText(new RegExp(`${run}-[a-p]+Q[a-p]+`))
  })

  await step("a selection's end handle drags it across to the next line", async () => {
    await panel.getByRole("textbox", { name: "Terminal input" }).focus()
    await page.keyboard.type(`printf 'one-%s-${run}\\ntwo-%s-${run}\\n' 1 2`)
    await page.keyboard.press("Enter")
    await expect(rows).toContainText(`two-2-${run}\n`)
    await panel.getByRole("textbox", { name: "Terminal input" }).blur()
    const from = await cellOf(`one-1-${run}`, 0)
    const to = await cellOf(`two-2-${run}`, `two-2-${run}`.length - 1)
    await fingers([[[from], 800], [[]]])
    const handle = await page.getByTestId("selection-handle-end").boundingBox()
    const knob = [handle.x + handle.width / 2, handle.y + handle.height / 2]
    // The finger sits on the knob, below the row it marks.
    const rowH = (await box()).height / (await rows.locator(":scope > div").count())
    await fingers([[[knob], 50], [[[to[0], to[1] + rowH * 0.6]], 100], [[]]])
    await expect(selectionBar.getByRole("button", { name: "Add to chat" })).toBeVisible()
  })

  await step("Add to chat puts exactly those two lines in the composer", async () => {
    await selectionBar.getByRole("button", { name: "Add to chat" }).click()
    await expect(selectionBar).toHaveCount(0)
    const composer = page.getByRole("textbox", { name: "Message input" })
    await expect.poll(() => composer.inputValue()).toContain(`one-1-${run}\ntwo-2-${run}`)
    expect(await composer.inputValue()).not.toContain("printf")
    await composer.fill("")
  })

  await step("hold on blank space: Paste and Select all; ⋯ opens the rest", async () => {
    const b = await box()
    await fingers([[[[b.x + b.width - 20, b.y + b.height - 20]], 800], [[]]])
    await expect(selectionBar.getByRole("button")).toHaveText(["Paste", "Select all", ""])
    await selectionBar.getByRole("button", { name: "More actions" }).click()
    const sheet = page.getByRole("dialog", { name: "Terminal" })
    await expect(sheet.getByRole("button")).toHaveText(["Paste", "Find", "Select all", "Larger text", "Smaller text", "Clear"])
  })

  await step("the sheet closes", async () => {
    const sheet = page.getByRole("dialog", { name: "Terminal" })
    await page.keyboard.press("Escape")
    await expect(sheet).toHaveCount(0)
  })

  await step("⋯ in the key bar opens the same actions", async () => {
    await keys.getByRole("button", { name: "More terminal actions" }).click()
    const sheet = page.getByRole("dialog", { name: "Terminal" })
    await expect(sheet.getByRole("button")).toHaveText(["Paste", "Find", "Select all", "Larger text", "Smaller text", "Clear"])
    await page.keyboard.press("Escape")
    await expect(sheet).toHaveCount(0)
  })

  await step("two fingers spread apart: the text grows, and a label says its size", async () => {
    const before = await rows.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
    const b = await box()
    const y = b.y + b.height / 2
    const cx = b.x + b.width / 2
    const frames = [[[[cx - 50, y]], 16], [[[cx - 50, y], [cx + 50, y]], 50]]
    for (let d = 60; d <= 100; d += 10) frames.push([[[cx - d, y], [cx + d, y]], 30])
    await fingers(frames)
    await expect(page.getByRole("status").filter({ hasText: /^Text size \d+$/ })).toBeVisible()
    await fingers([[[]]])
    await expect.poll(() => rows.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThan(before)
  })

  await step("⋯ → Text size from Settings puts it back", async () => {
    await keys.getByRole("button", { name: "More terminal actions" }).click()
    const sheet = page.getByRole("dialog", { name: "Terminal" })
    await sheet.getByRole("button", { name: "Text size from Settings" }).click()
    await expect(sheet).toHaveCount(0)
    await expect(page.getByRole("status").filter({ hasText: "Text size 13" })).toBeVisible()
  })

  await step("keyboard up: the same row, its last key now hides the keyboard", async () => {
    await panel.getByRole("textbox", { name: "Terminal input" }).focus()
    // The soft keyboard takes the bottom of the screen: the visible viewport shrinks.
    await page.setViewportSize({ width: size.width, height: size.height - 300 })
    await expect.poll(keyNames).toEqual([...KEYS, "Hide keyboard"])
    expect(await keys.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false)
  })

  await step("keyboard down again", async () => {
    await page.setViewportSize(size)
    await expect(keys.getByRole("button", { name: "Show keyboard" })).toBeVisible()
  })

  await reloadDuringFullScreenProgram()
}
