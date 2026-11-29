// Run a command in the terminal of a session's workspace; on a phone, drive
// the key bar and the touch gestures.
// Feature notes: ../../features/terminal.md
import { existsSync } from "node:fs"

export default async function terminal({ page, expect, step, seedSession, open, openInReviewPanel, run, demo, phone, hold }) {
  const id = await seedSession(`Terminal session ${run}`)
  const marker = `terminal-${run}-${Date.now()}.txt`

  if (!phone) {
    await step("open a terminal from the palette while in chat: typing goes to the shell", async () => {
      await open(`/${id}`)
      const input = page.getByRole("textbox", { name: "Message input" })
      await input.click()
      await expect(input).toBeFocused()
      await page.keyboard.press("ControlOrMeta+k")
      const palette = page.getByRole("dialog", { name: "Command palette" })
      await expect(palette.getByRole("textbox")).toBeFocused()
      await page.keyboard.type("Open Terminal")
      await palette.getByRole("button", { name: /^Open Terminal/ }).click()
      await expect(palette).toHaveCount(0)
      const shell = page.getByRole("complementary", { name: "Review panel" })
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
      await page.getByRole("button", { name: "Review panel", exact: true }).click()
      await expect(shell).toBeHidden()
    })
  }

  // Last at each width: it changes the shell's last command and screen.
  // Needs a backend built with DRIVE_FEATURES=vt-mirror (and the same for `run`).
  async function reloadDuringFullScreenProgram() {
    if (!process.env.DRIVE_FEATURES?.includes("vt-mirror")) return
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
      await page.getByRole("textbox", { name: "Message input" }).waitFor()
      await page.getByRole("complementary", { name: "Review panel" }).waitFor({ timeout: 3000 }).catch(() => {})
      panel = await openInReviewPanel("Terminal", (p) => p.getByRole("textbox", { name: "Terminal input" }))
      await expect(panel.locator(".xterm-rows")).toContainText("ALT-42")
      // Leaving the program shows the shell as it was before it, not its output.
      await panel.getByRole("textbox", { name: "Terminal input" }).focus()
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
    await step("typing in chat while the shell exits and reconnects: the chat keeps the keys", async () => {
      const input = page.getByRole("textbox", { name: "Message input" })
      await panel.getByRole("textbox", { name: "Terminal input" }).focus()
      await page.keyboard.type("sleep 1; exit")
      await page.keyboard.press("Enter")
      await input.click()
      await page.keyboard.type(`while-exit-${run} `)
      const reconnect = panel.getByRole("button", { name: "Reconnect" })
      await expect(reconnect).toBeVisible()
      await expect(input).toBeFocused()
      // Reconnect, then straight back to the chat while the shell comes up.
      await reconnect.click()
      await input.click()
      await page.keyboard.type(`while-reconnect-${run}`)
      await expect(reconnect).toHaveCount(0)
      await expect(panel.locator(".xterm-rows")).toContainText("%")
      await page.waitForTimeout(500)
      await expect(input).toBeFocused()
      await expect(input).toHaveValue(`while-exit-${run} while-reconnect-${run}`)
      await input.fill("")
    })
  }

  if (!phone) return reloadDuringFullScreenProgram()

  const rows = panel.locator(".xterm-rows")
  const keys = panel.getByRole("toolbar", { name: "Terminal keys" })
  const size = page.viewportSize()
  const rowsText = () => rows.innerText()
  const count = async (text) => (await rowsText()).split(text).length - 1
  // Fingers on the terminal, through the browser's touch input: each frame is
  // the touch points at that moment (none: lifted), then a pause in ms.
  const box = async () => (await panel.locator(".xterm-screen").boundingBox())
  async function fingers(frames) {
    const cdp = await page.context().newCDPSession(page)
    let down = false
    for (const [points, wait = 0] of frames) {
      const type = points.length === 0 ? "touchEnd" : down ? "touchMove" : "touchStart"
      await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], i) => ({ x, y, id: i })) })
      down = points.length > 0
      if (wait) await page.waitForTimeout(wait)
    }
    await cdp.detach()
  }

  await step("keyboard down: the keys that answer a prompt", async () => {
    await expect(keys.getByRole("button", { name: "Enter" })).toBeVisible()
    await expect(keys.getByRole("button", { name: "Show keyboard" })).toBeVisible()
    await expect(keys.getByRole("button", { name: "Ctrl", exact: true })).toHaveCount(0)
  })

  await step("↑ then Enter from the bar runs the last command again", async () => {
    const before = await count("drive-42")
    await keys.getByRole("button", { name: "Arrow up" }).click()
    await keys.getByRole("button", { name: "Enter" }).click()
    await expect.poll(() => count("drive-42")).toBeGreaterThan(before)
  })

  await step("a double tap sends Tab, which completes a file name", async () => {
    await panel.getByRole("textbox", { name: "Terminal input" }).focus()
    await page.keyboard.type("cat READ")
    const b = await box()
    const at = [b.x + b.width / 2, b.y + b.height / 2]
    await fingers([[[at]], [[], 80], [[at]], [[]]])
    await expect(rows).toContainText("cat README.md")
    await keys.getByRole("button", { name: "Send Ctrl+C (interrupt)" }).click()
  })

  await step("hold, then drag up: the arrow key brings back the last command", async () => {
    await panel.getByRole("textbox", { name: "Terminal input" }).focus()
    await page.keyboard.type(`echo hold-${run}`)
    await page.keyboard.press("Enter")
    await expect(rows).toContainText(`hold-${run}\n`)
    const b = await box()
    const x = b.x + b.width / 2
    const y = b.y + b.height / 2
    // A short drag, lifted before the slowest repeat (300 ms): one arrow up.
    await fingers([[[[x, y]], 700], [[[x, y - 20]], 150], [[]]])
    // The line after the last prompt (wrapped over several rows).
    await expect.poll(async () => (await rowsText()).split("% ").at(-1).replace(/\n/g, "")).toContain(`echo hold-${run}`)
    // The hold's release opened no menu.
    await expect(page.getByRole("dialog", { name: "Terminal" })).toHaveCount(0)
    await keys.getByRole("button", { name: "Send Ctrl+C (interrupt)" }).click()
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

  await step("a pinch makes the text bigger, and More resets it", async () => {
    const fontSize = () => rows.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
    const before = await fontSize()
    const b = await box()
    const cx = b.x + b.width / 2
    const cy = b.y + b.height / 2
    const frames = []
    for (let r = 40; r <= 80; r += 5) frames.push([[[cx - r, cy], [cx + r, cy]], 16])
    frames.push([[]])
    await fingers(frames)
    await expect.poll(fontSize).toBeGreaterThan(before)
    await keys.getByRole("button", { name: "More keys" }).click()
    await page.getByRole("button", { name: "Reset" }).click()
    await expect.poll(fontSize).toBe(before)
    await expect(page.getByRole("dialog", { name: "More keys" })).toHaveCount(0)
  })

  await step("a long press opens the terminal menu: four rows", async () => {
    await hold(panel.locator(".xterm-screen"))
    const menu = page.getByRole("dialog", { name: "Terminal" })
    await expect(menu.getByRole("button")).toHaveText(["Select Text", "Paste", "Find", "Clear"])
    await page.keyboard.press("Escape")
    await expect(menu).toHaveCount(0)
  })

  await step("keyboard up: the typing keys, in one row", async () => {
    await panel.getByRole("textbox", { name: "Terminal input" }).focus()
    // The soft keyboard takes the bottom of the screen: the visible viewport shrinks.
    await page.setViewportSize({ width: size.width, height: size.height - 300 })
    await expect(keys.getByRole("button", { name: "Ctrl", exact: true })).toBeVisible()
    await expect(keys.getByRole("button", { name: "Arrow right" })).toBeVisible()
    await expect(keys.getByRole("button", { name: "More keys" })).toBeVisible()
    const scrolls = await keys.evaluate((el) => el.scrollWidth > el.clientWidth)
    expect(scrolls).toBe(false)
  })

  await step("keyboard down again: the reading keys come back", async () => {
    await page.setViewportSize(size)
    await expect(keys.getByRole("button", { name: "Enter" })).toBeVisible()
  })

  await reloadDuringFullScreenProgram()
}
