// An empty canvas: desktop and tablet say "No tab open" and point a dotted
// arrow at the strip's "+"; ⌘T opens its menu there. A phone lists what the
// canvas can open instead.
// Feature notes: ../../features/canvas-empty.md

export default async function canvasEmpty({ page, expect, step, seedSession, open, run, phone }) {
  const id = await seedSession(`Empty canvas ${run}`)
  const canvas = page.getByRole("complementary", { name: "Canvas" })
  const plus = canvas.getByRole("button", { name: "Open in canvas", exact: true })
  // The arrow is drawn for the eye only (aria-hidden): reached by its data attribute.
  const arrow = canvas.locator("[data-dock-empty-arrow]")

  /** The arrow's head tip sits under the middle of "+", just below it. */
  const expectArrowUnderPlus = async () => {
    await expect(arrow).toHaveCount(1)
    const at = await plus.boundingBox()
    const tip = await arrow.locator("path").last().evaluate((head) => {
      const [x, y] = head.getAttribute("d").split(" L")[1].split(" ").map(Number)
      const box = head.ownerSVGElement.getBoundingClientRect()
      return { x: box.left + x, y: box.top + y }
    })
    expect(Math.abs(tip.x - (at.x + at.width / 2))).toBeLessThan(2)
    expect(tip.y).toBeGreaterThan(at.y + at.height)
    expect(tip.y).toBeLessThan(at.y + at.height + 16)
  }

  await step("open the canvas on a chat with no tab open", async () => {
    await open(`/${id}`)
    if (!(await canvas.isVisible())) await page.getByRole("button", { name: "Canvas", exact: true }).click()
    await expect(canvas).toBeVisible()
  })

  if (phone) {
    await step("a phone lists what the canvas can open, one tap each", async () => {
      await expect(canvas.getByRole("group", { name: "Views" }).getByRole("button", { name: "Changes" })).toBeVisible()
      await expect(canvas.getByText("No tab open")).toHaveCount(0)
    })

    await step("Automations and Usage come last, in the computer's own group", async () => {
      const groups = canvas.locator("[data-dock-launcher] > [role=group]")
      const names = await groups.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")))
      expect(names.slice(0, 2)).toEqual(["Views", "Tools"])
      expect(names[2]).toMatch(/^On /)
      const computer = groups.nth(2)
      await expect(computer.getByRole("button", { name: "Automations" })).toBeVisible()
      await expect(computer.getByRole("button", { name: "Usage" })).toBeVisible()
      // Find file is named without "…" in the list and in the + sheet alike.
      await expect(canvas.getByRole("button", { name: "Find file", exact: true })).toBeVisible()
      await page.getByRole("button", { name: "Open in canvas", exact: true }).click()
      const sheet = page.getByRole("dialog", { name: "Open in canvas" })
      await expect(sheet.getByRole("button", { name: "Find file", exact: true })).toBeVisible()
      await expect(sheet.getByRole("button", { name: "Find file…" })).toHaveCount(0)
      await page.keyboard.press("Escape")
    })

    await step("with three tabs open, the active tab shows whole, its × included", async () => {
      await canvas.getByRole("button", { name: "Changes" }).click()
      for (let i = 0; i < 2; i++) {
        await page.getByRole("button", { name: "Open in canvas", exact: true }).click()
        await page.getByRole("dialog", { name: "Open in canvas" }).getByRole("button", { name: "Terminal" }).click()
      }
      const scroller = canvas.locator("[data-dock-tab-scroller]")
      const active = scroller.locator("[data-dock-tab]:has([aria-current=true])")
      await expect(active).toHaveCount(1)
      // The strip narrows twice as its tab list button and count show, and scrolls after each.
      await expect(async () => {
        const box = await scroller.boundingBox()
        const tab = await active.boundingBox()
        expect(tab.x).toBeGreaterThanOrEqual(box.x - 1)
        expect(tab.x + tab.width).toBeLessThanOrEqual(box.x + box.width + 1)
      }).toPass({ timeout: 2000 })
      // Terminals belong to the workspace: close them, so the next width starts empty.
      const close = canvas.getByRole("button", { name: /^Close (Terminal|Changes)/ })
      for (let i = 0; i < 5 && (await close.count()) > 0; i++) await close.first().click()
      await expect(canvas.locator("[data-dock-tab]")).toHaveCount(0)
    })
    return
  }

  await step("it says no tab is open and the arrow points at +", async () => {
    await expect(canvas.getByText("No tab open")).toBeVisible()
    await expect(canvas.getByText(/^Open one with \+/)).toBeVisible()
    await expect(canvas.getByRole("button", { name: /^Changes/ })).toHaveCount(0)
    await expectArrowUnderPlus()
  })

  await step("after the arrow has played, it rests drawn", async () => {
    // Journeys run with reduced motion; with motion it plays for about 4s.
    await page.emulateMedia({ reducedMotion: "no-preference" })
    // One button in the window's corner hides and shows it, without moving.
    const corner = page.getByRole("button", { name: "Canvas", exact: true })
    const icon = () => corner.locator("svg").boundingBox()
    const before = await icon()
    await corner.click()
    await expect(canvas).toBeHidden()
    expect(await icon()).toEqual(before)
    await corner.click()
    await expect(canvas.getByText("No tab open")).toBeVisible()
    await page.waitForTimeout(4500)
    await expectArrowUnderPlus()
    await page.emulateMedia({ reducedMotion: "reduce" })
  })

  await step("maximized, the arrow still points at +", async () => {
    const maximize = canvas.getByRole("button", { name: /^Maximize canvas/ })
    if (await maximize.count()) {
      await maximize.click()
      await expect(canvas.getByRole("button", { name: /^Restore canvas/ })).toBeVisible()
      await page.waitForTimeout(500)
      await expectArrowUnderPlus()
    }
  })

  await step("⌘T opens the + menu over the empty canvas", async () => {
    await page.keyboard.press("ControlOrMeta+t")
    const menu = page.getByRole("menu", { name: "Open in canvas" })
    await expect(menu.getByRole("menuitem", { name: "Changes" })).toBeVisible()
    await menu.getByRole("menuitem", { name: "Changes" }).click()
  })

  await step("closing the last tab closes the canvas", async () => {
    await canvas.getByRole("button", { name: "Close Changes" }).click()
    await expect(canvas).toBeHidden()
  })
}
