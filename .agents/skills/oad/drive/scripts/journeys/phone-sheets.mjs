// No menu floats on a phone: every choice opens as a sheet from the bottom
// (design/phone.md → Menus are action sheets). The new chat's workspace chip,
// the context ring, the Appearance theme pickers, the command palette and
// the selects of the automation editor open sheets on a phone and stay
// floating panels at desktop width. Action sheets are words only, with no
// Cancel row. "+" opens on its main page. A named sheet shows its name under
// the handle. On a phone a form (New agent) is a sheet with Cancel · title ·
// Create in its bar, and an agent's file opens as a page inside Settings whose
// ‹ asks "Discard changes?" once and whose Discard drops the edits.
// Feature notes: ../../features/phone-sheets.md

export default async function phoneSheets({ page, expect, step, phone, open, newSessionInDemo, send, run, openInReviewPanel, hold }) {
  // The step's own screenshot comes after the sheet closed: keep one while it is open.
  const width = phone ? "phone" : "desktop"
  const shot = (name) => page.screenshot({ path: `${process.env.OUT_DIR}/phone-sheets-${width}-open-${name}.png` })
  const sheet = (name) => page.locator(`[data-bottom-sheet][aria-label="${name}"]`)
  const closeSheet = async () => {
    await page.keyboard.press("Escape")
    await expect(page.locator("[data-bottom-sheet]")).toHaveCount(0)
  }

  await step("the new chat's workspace chip opens the workspaces in a sheet on a phone, a floating list on a desktop", async () => {
    await open("/")
    await page.getByRole("button", { name: "New session", exact: true }).click()
    await page.getByRole("button", { name: /^(Workspace|Repo|Folder): .*Change workspace$/ }).click()
    await expect(page.getByRole("listbox", { name: "Workspaces" })).toBeVisible()
    if (phone) {
      await expect(sheet("Workspace")).toBeVisible()
      await expect(sheet("Workspace").getByRole("listbox", { name: "Workspaces" })).toBeVisible()
      // A row is a finger's height.
      const row = await sheet("Workspace").getByRole("option").first().boundingBox()
      expect(row.height).toBeGreaterThanOrEqual(40)
    } else {
      await expect(page.locator("[data-bottom-sheet]")).toHaveCount(0)
    }
    await shot("workspace")
    await page.keyboard.press("Escape")
  })

  await step("the context ring's numbers open in a sheet titled Context on a phone", async () => {
    await newSessionInDemo()
    await send(`phone sheets ${run}`)
    await expect(page.getByLabel("Transcript").getByText(new RegExp(`^Stub reply \\(\\w+\\): phone sheets ${run}`))).toBeVisible({ timeout: 20000 })
    await page.getByRole("button", { name: /^Context \d+% full/ }).click()
    if (phone) {
      await expect(sheet("Context")).toBeVisible()
      // The sheet's name, under its handle, in the one place every sheet shows it.
      await expect(sheet("Context").locator("[data-sheet-title]")).toHaveText("Context")
      await shot("context")
      await closeSheet()
    } else {
      await expect(page.locator('[data-slot="popover-content"]')).toBeVisible()
      await expect(page.locator("[data-bottom-sheet]")).toHaveCount(0)
      await page.keyboard.press("Escape")
    }
  })

  await step('"+" opens on its main page', async () => {
    await page.getByRole("button", { name: /^Add to message/ }).click()
    const menu = page.getByRole("dialog", { name: "Add to message" })
    await expect(menu.getByRole("button", { name: /Commands and skills/ })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(menu).toHaveCount(0)
  })

  await step("the command palette is a full sheet on a phone, a card on a desktop", async () => {
    // A phone has no keys: Find file is a row of the canvas's list.
    if (phone) {
      await page.getByRole("button", { name: "Canvas", exact: true }).click()
      const canvas = page.getByRole("complementary", { name: "Canvas" })
      await expect(canvas.getByRole("button", { name: "Back to Session" })).toBeVisible()
      // A terminal an earlier journey left in demo opens in the list's place: "+" lists the same.
      if (await canvas.getByRole("button", { name: "Close Terminal 1" }).isVisible()) {
        await canvas.getByRole("button", { name: "Open in canvas" }).click()
        await page.getByRole("dialog", { name: "Open in canvas" }).getByRole("button", { name: /^Find file/ }).click()
      } else {
        await canvas.getByRole("button", { name: /^Find file/ }).click()
      }
    } else {
      await page.keyboard.press("ControlOrMeta+k")
    }
    const palette = page.getByRole("dialog", { name: "Command palette" })
    await expect(palette).toBeVisible()
    // Journeys run with reduced motion, which drops the grabber: the sheet
    // shows by its size, the screen's height down to its foot, not a card.
    const box = await palette.boundingBox()
    const screenHeight = page.viewportSize().height
    await shot("palette")
    if (phone) {
      expect(box.y + box.height).toBeGreaterThan(screenHeight - 40)
      // The list fills the sheet: a long one is not cut above empty space.
      const list = await palette.getByRole("listbox", { name: "Results" }).boundingBox()
      expect(list.y + list.height).toBeGreaterThan(screenHeight - 60)
    }
    else expect(box.y + box.height).toBeLessThan(screenHeight - 100)
    await page.keyboard.press("Escape")
    await expect(palette).toHaveCount(0)
  })

  await step("the automation editor's When? opens its choices in a sheet on a phone", async () => {
    const panel = await openInReviewPanel("Automations", (p) => p.getByRole("button", { name: "New", exact: true }).first())
    await panel.getByRole("button", { name: "New", exact: true }).first().click()
    await expect(panel.getByRole("heading", { name: "New automation" })).toBeVisible()
    await panel.locator("#" + (await panel.getByText("When?", { exact: true }).first().getAttribute("for"))).click()
    if (phone) {
      await expect(sheet("When?")).toBeVisible()
      await expect(sheet("When?").getByRole("listbox", { name: "When?" }).getByRole("option").first()).toBeVisible()
      const row = await sheet("When?").getByRole("option").first().boundingBox()
      expect(row.height).toBeGreaterThanOrEqual(40)
      await shot("when")
      await closeSheet()
    } else {
      await expect(page.locator('[data-slot="dropdown-panel"]')).toBeVisible()
      await shot("when")
      await page.keyboard.press("Escape")
    }
  })

  await step("Appearance's theme picker opens in a sheet on a phone", async () => {
    await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).first().click()
    await page.getByRole("button", { name: /^Appearance/ }).first().click()
    await page.getByRole("button", { name: "Dark theme" }).click()
    await expect(page.getByRole("listbox", { name: "Dark theme" })).toBeVisible()
    if (phone) await expect(sheet("Dark theme")).toBeVisible()
    else await expect(page.locator("[data-bottom-sheet]")).toHaveCount(0)
    await shot("theme")
    if (phone) {
      // A tap on Settings under the sheet only closes the sheet: the theme stays.
      const theme = page.getByRole("radiogroup", { name: "Theme" })
      const before = await theme.getByRole("radio", { checked: true }).textContent()
      const other = theme.getByRole("radio", { checked: false }).first()
      const box = await other.boundingBox()
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await expect(page.locator("[data-bottom-sheet]")).toHaveCount(0)
      await expect(theme.getByRole("radio", { checked: true })).toHaveText(before)
    } else {
      await page.keyboard.press("Escape")
    }
  })

  if (phone) await step("action sheets are words only, with no Cancel row", async () => {
    await open("/")
    const actions = page.locator("[data-action-sheet]")
    await hold(page.getByRole("button", { name: "New session", exact: true }))
    await expect(actions).toBeVisible({ timeout: 3000 })
    await expect(actions.getByRole("button", { name: "Cancel" })).toHaveCount(0)
    await expect(actions.locator("[data-action-sheet-item] svg:not(.lucide-check)")).toHaveCount(0)
    await shot("actions")
    await closeSheet()
  })

  if (phone) await step("New agent is a sheet with Cancel · New agent · Create in its bar", async () => {
    await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).first().click()
    await page.getByRole("button", { name: /^Agents/ }).first().click()
    await page.getByRole("button", { name: "New agent" }).click()
    const form = page.locator("[data-dialog-sheet]")
    await expect(form).toBeVisible()
    const bar = form.locator('[data-button-style="sheet-bar"]')
    await expect(bar.getByRole("button")).toHaveText(["Cancel", "Create"])
    // The bar is the sheet's top line, the title between its buttons; no ×.
    const [formBox, barBox, titleBox] = await Promise.all([form.boundingBox(), bar.boundingBox(), form.getByRole("heading", { name: "New agent" }).boundingBox()])
    expect(Math.abs(barBox.y - formBox.y)).toBeLessThan(2)
    expect(Math.abs(titleBox.y - barBox.y)).toBeLessThan(2)
    await expect(form.getByRole("button", { name: "Close" })).toHaveCount(0)
    await form.getByRole("textbox", { name: "Agent name" }).fill(`drive-${run}`.toLowerCase().replace(/[^a-z0-9-]/g, "-"))
    await shot("new-agent")
    await bar.getByRole("button", { name: "Create" }).click()
    await expect(form).toHaveCount(0)
  })

  if (phone) await step("an agent's file opens inside Settings; ‹ with edits asks once and Discard drops them", async () => {
    const name = `drive-${run}`.toLowerCase().replace(/[^a-z0-9-]/g, "-")
    const editor = page.locator('[data-agents-editor="phone"]')
    await expect(editor).toBeVisible()
    // A page of the Settings sheet, with its bar: ‹ Agents · the file · Save.
    await expect(page.locator("[data-settings-modal]").locator('[data-agents-editor="phone"]')).toHaveCount(1)
    await expect(editor.getByRole("heading", { name: `${name}.md` })).toBeVisible()
    const text = editor.getByRole("textbox", { name: `Edit ${name}.md` })
    await expect(text).not.toHaveValue("")
    const saved = await text.inputValue()
    await text.fill(`${saved}\nunsaved ${run}`)
    await editor.getByRole("button", { name: "Back to Agents" }).click()
    const ask = page.getByRole("dialog", { name: "Discard changes?" })
    await expect(ask).toBeVisible()
    await expect(ask).toContainText("Your unsaved changes will be lost.")
    await shot("discard")
    await ask.getByRole("button", { name: "Discard changes" }).click()
    await expect(editor).toHaveCount(0)
    // Back on the list, one question was enough; reopening shows the saved text.
    await expect(page.getByRole("dialog", { name: "Discard changes?" })).toHaveCount(0)
    await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: new RegExp(`^${name} `) }).click()
    await expect(text).toHaveValue(saved)
    await editor.getByRole("button", { name: "Back to Agents" }).click()
    await expect(editor).toHaveCount(0)
  })
}
