// No menu floats on a phone: every choice opens as a sheet from the bottom
// (design/phone.md → Menus are action sheets). The new chat's workspace chip,
// the context ring, the Appearance theme pickers, the command palette and
// the selects of the automation editor open sheets on a phone and stay
// floating panels at desktop width. Action sheets are words only, with no
// Cancel row. "+" opens on its main page.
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
      await expect(sheet("Context").getByText("Context", { exact: true }).first()).toBeVisible()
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
      await page.getByRole("complementary", { name: "Canvas" }).getByRole("button", { name: /^Find file/ }).click()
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
    if (phone) expect(box.y + box.height).toBeGreaterThan(screenHeight - 40)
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
}
