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
    // Covering the chat (a tablet), the canvas hides from its own strip.
    const hide = canvas.getByRole("button", { name: /^Hide canvas/ })
    if (await hide.count()) await hide.click()
    else await page.getByRole("button", { name: "Canvas", exact: true }).click()
    await expect(canvas).toBeHidden()
    await page.getByRole("button", { name: "Canvas", exact: true }).click()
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
    await page.keyboard.press("Escape")
    await expect(menu).toHaveCount(0)
  })
}
