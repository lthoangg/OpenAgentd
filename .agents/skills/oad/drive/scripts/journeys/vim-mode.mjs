// Vim mode: the switch in Settings → Keyboard shortcuts (desktop only), j/k
// reading the transcript three lines with Jump to latest, and the sheet's Vim
// mode group. A phone never shows the switch.
// Feature notes: ../../features/vim-mode.md
import { mkdirSync } from "node:fs"

import { seedChat } from "../seed-chat.mjs"

const SHOTS = process.env.STAGE_SHOTS

export default async function vimMode({ page, expect, step, open, phone, sandbox, run }) {
  const settings = page.getByRole("dialog", { name: "Settings" })
  const vimSwitch = page.getByRole("switch", { name: "Vim keybindings" })
  const transcript = page.getByLabel("Transcript", { exact: true })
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
    await expect(transcript.getByText(`Final turn ${run}`)).toBeVisible()
    // The composer holds focus on open, so click the reading surface first:
    // a bare j or k in a field keeps typing.
    await transcript.click({ position: { x: 8, y: 8 } })
    await expect(page.getByRole("textbox", { name: "Message input" })).not.toBeFocused()
    const before = await transcript.evaluate((el) => el.scrollTop)
    await page.keyboard.press("k")
    await expect.poll(async () => transcript.evaluate((el) => el.scrollTop)).toBeLessThan(before)
    await expect(page.getByRole("button", { name: /^Jump to latest/ }).first()).toBeVisible()
  })

  await step("j scrolls the transcript down again, three lines at a time", async () => {
    const before = await transcript.evaluate((el) => el.scrollTop)
    await page.keyboard.press("j")
    await expect.poll(async () => transcript.evaluate((el) => el.scrollTop)).toBeGreaterThan(before)
  })

  await step("the shortcuts sheet lists the mode's keys while it is on", async () => {
    await page.keyboard.press("ControlOrMeta+/")
    const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" })
    await expect(sheet.getByRole("heading", { name: "Vim keybindings", exact: true })).toBeVisible()
    await expect(sheet.getByText("Scroll the area in front three lines")).toBeVisible()
    await expect(sheet.getByText("Reload the preview page")).toBeVisible()
    await sheet.getByRole("heading", { name: "Vim keybindings", exact: true }).scrollIntoViewIfNeeded()
    await shot("sheet")
    await page.keyboard.press("Escape")
    await expect(sheet).toHaveCount(0)
  })
}
