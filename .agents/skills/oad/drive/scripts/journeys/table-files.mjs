// A .csv opens as a table: quoted cells, a header that stays, Find in a long
// file, a wide file, and Source (where a cited line lands).
// Feature notes: ../../features/viewers.md
import { writeFileSync } from "node:fs"

export default async function tableFiles({ page, expect, step, phone, newSessionInDemo, send, run, demo }) {
  const panel = page.getByRole("complementary", { name: "Canvas" })
  const orders = `orders-${run}.csv`
  const long = `long-${run}.csv`
  const wide = `wide-${run}.csv`
  const note = "Leave it with the neighbour if nobody answers, and call before the delivery van arrives at the gate."
  writeFileSync(`${demo}/${orders}`, `order;customer;city;total;note\n1001;"Nguyễn; An";Hà Nội;1.250,50;"${note}"\n1002;Bình;Huế;80,00;\n1003;"Say ""hi""";Đà Nẵng;7,25;"two\nlines"\n`)
  writeFileSync(`${demo}/${long}`, "id,name,city,status,updated,owner,team,score,notes\n" + Array.from({ length: 50_000 }, (_, i) => `${i},Item ${i},City ${i % 90},open,2026-12-22,owner-${i % 7},team-${i % 5},${i * 3},${i === 43_210 ? `needle-${run}` : "-"}`).join("\n"))
  writeFileSync(`${demo}/${wide}`, [0, 1, 2].map((r) => Array.from({ length: 150 }, (_, c) => (r ? r * c : `col${c}`)).join(",")).join("\n"))

  /** Open a file from the chat; a phone goes back to the chat first. */
  const openFile = async (name) => {
    if (phone && (await panel.isVisible())) await page.getByRole("button", { name: "Back to Session", exact: true }).click()
    await page.getByRole("button", { name, exact: true }).first().click()
    return panel.getByRole("table", { name: name.replace(/:\d+$/, "") })
  }

  /** The file's actions: a toolbar row, or on a phone ⋯ in the bar. */
  const act = async (role, name) => {
    if (!phone) return panel.getByRole(role, { name }).click()
    await panel.getByRole("button", { name: "File actions" }).click()
    await page.locator("[data-bottom-sheet]").getByRole(role, { name }).click()
  }

  await newSessionInDemo()
  await send(`Look at \`${orders}\` and \`${long}\` and \`${wide}\` and \`${orders}:3\``)

  await step("a .csv opens as a table with its quoted cells whole", async () => {
    const table = await openFile(orders)
    await expect(table.getByRole("columnheader")).toHaveText(["order", "customer", "city", "total", "note"])
    await expect(table.getByRole("cell", { name: "Nguyễn; An", exact: true })).toBeVisible()
    await expect(table.getByRole("cell", { name: 'Say "hi"', exact: true })).toBeVisible()
    if (!phone) await expect(panel.getByRole("radio", { name: "Rendered" })).toBeChecked()
    // Every column lines up with its header.
    const left = (role) => table.getByRole(role).evaluateAll((els) => els.slice(0, 5).map((el) => Math.round(el.getBoundingClientRect().x)))
    expect(await left("cell")).toEqual(await left("columnheader"))
  })

  await step("Source shows the file's lines", async () => {
    await act("radio", "Source")
    await expect(panel.getByRole("button", { name: "Select line 2" })).toBeVisible()
    await act("radio", "Rendered")
    await expect(panel.getByRole("table", { name: orders })).toBeVisible()
  })

  await step("a cited line opens in Source", async () => {
    await openFile(`${orders}:3`)
    await expect(panel.getByRole("button", { name: "Add comment for line 3" })).toBeVisible()
  })

  await step("a long file draws only the rows near view", async () => {
    const table = await openFile(long)
    await expect(table).toHaveAttribute("aria-rowcount", "50001")
    expect(await table.getByRole("row").count()).toBeLessThan(150)
  })

  await step("Find reaches a far row and column, and the header stays in view", async () => {
    if (phone) await act("button", "Find in file")
    else {
      await panel.getByRole("button", { name: "File actions" }).click()
      await page.getByRole("menuitem", { name: "Find in file" }).click()
    }
    await panel.getByRole("searchbox", { name: "Find in file" }).fill(`needle-${run}`)
    await expect(panel.getByRole("status")).toHaveText("1 of 1")
    const table = panel.getByRole("table", { name: long })
    await expect(table.getByRole("cell", { name: `needle-${run}` })).toBeInViewport()
    await expect(table.getByRole("columnheader", { name: "notes" })).toBeInViewport()
    // The find bar is above the header, and a longer number far down still fits on one line.
    const bar = await panel.getByRole("search", { name: "Find in file" }).boundingBox()
    const head = await table.getByRole("columnheader", { name: "notes" }).boundingBox()
    expect(bar.y + bar.height).toBeLessThanOrEqual(head.y)
    const row = table.getByRole("row", { name: /43211 / })
    expect((await row.getByRole("cell", { name: "129633" }).boundingBox()).height).toBeLessThan(40)
  })

  await step("a wide file says how many columns it leaves out", async () => {
    await openFile(wide)
    await expect(panel.getByRole("search", { name: "Find in file" })).toHaveCount(0)
    await expect(panel.getByText("Showing the first 100 of 150 columns. Source has them all.")).toBeVisible()
  })
}
