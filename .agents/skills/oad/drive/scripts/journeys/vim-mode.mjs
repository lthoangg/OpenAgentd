// Vim mode: the switch in Settings → Keyboard shortcuts (desktop only), bare
// keys that never type and show the quiet i strip, i putting focus in the
// composer, j/k/gg/G reading the transcript, Space leading off controls while
// a focused button keeps Space, and the sheet's Vim mode group built from the
// one key table. A phone never shows the switch.
// Feature notes: ../../features/vim-mode.md
import { mkdirSync } from "node:fs"

import { seedChat } from "../seed-chat.mjs"

const SHOTS = process.env.STAGE_SHOTS

export default async function vimMode({ page, expect, step, open, phone, sandbox, run }) {
  const settings = page.getByRole("dialog", { name: "Settings" })
  const vimSwitch = page.getByRole("switch", { name: "Vim keybindings" })
  const transcript = page.getByLabel("Transcript", { exact: true })
  const input = page.getByRole("textbox", { name: "Message input" })
  const hint = page.getByText("Press i to write")
  const scrollTop = () => transcript.evaluate((el) => el.scrollTop)
  const fromEnd = () => transcript.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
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
    await shot("settings-off")
    await vimSwitch.click()
    await expect(vimSwitch).toHaveAttribute("aria-checked", "true")
    await shot("settings-on")
    await page.keyboard.press("Escape")
  })

  if (phone) return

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

  await step("gg goes to the top and G to the bottom of the transcript", async () => {
    // The transcript draws a window of turns, and Home draws earlier ones as it
    // reaches the edge; the second gg reaches the very first turn, as Home does.
    await page.keyboard.press("g")
    await page.keyboard.press("g")
    await expect.poll(fromEnd).toBeGreaterThan(1000)
    await page.keyboard.press("g")
    await page.keyboard.press("g")
    await expect.poll(scrollTop).toBe(0)
    await page.keyboard.press("Shift+G")
    await expect.poll(fromEnd).toBeLessThanOrEqual(1)
  })

  await step("a prefix waits for the next key and Esc ends it without moving", async () => {
    // From the bottom the first g g reveals the window's earlier turns and
    // holds the view, so a second g g reaches the very first turn.
    await page.keyboard.press("g")
    await page.keyboard.press("g")
    await page.keyboard.press("g")
    await page.keyboard.press("g")
    await expect.poll(scrollTop).toBe(0)
    await page.keyboard.press("g")
    await page.keyboard.press("Escape")
    await expect.poll(scrollTop).toBe(0)
    // Space opens the leader wait; the next key ends it and acts as itself.
    await page.keyboard.press("Space")
    await page.keyboard.press("j")
    await expect.poll(scrollTop).toBeGreaterThan(0)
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
    await expect(sheet.getByText("Write a message", { exact: true })).toBeVisible()
    await expect(sheet.getByText("Leader key", { exact: true })).toBeVisible()
    await expect(sheet.getByText("Scroll the area in front three lines")).toHaveCount(0)
    await sheet.getByRole("heading", { name: "Vim keybindings", exact: true }).scrollIntoViewIfNeeded()
    await shot("sheet")
    await page.keyboard.press("Escape")
    await expect(sheet).toHaveCount(0)
  })
}
