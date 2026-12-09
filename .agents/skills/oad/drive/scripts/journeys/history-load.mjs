// A saved chat whose history does not come (a dropped connection, a gateway
// error) says it cannot reach the server, with Retry, not the empty "Ask
// anything" state; Retry loads the chat.
// Feature notes: ../../features/history-load.md
export default async function historyLoad({ page, expect, step, open, run, seedSession }) {
  const id = await seedSession(`History ${run}`)
  const history = new RegExp(`/agent/${id}/history`)
  const busy = (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "The server is busy." }) })

  await step("a saved chat whose history fails says the server cannot be reached, not that the chat is empty", async () => {
    await page.route(history, busy)
    await open(`/${id}`)
    const main = page.getByRole("main")
    await expect(main.getByText("Can't reach the server")).toBeVisible({ timeout: 20_000 })
    await expect(main.getByRole("button", { name: "Retry", exact: true })).toBeVisible()
    await expect(main.getByText("Ask anything")).toHaveCount(0)
  })

  await step("Retry loads the chat", async () => {
    await page.unroute(history)
    await page.getByRole("main").getByRole("button", { name: "Retry", exact: true }).click()
    await expect(page.getByLabel("Transcript").getByText(`History ${run}`).first()).toBeVisible()
    await expect(page.getByText("Can't reach the server")).toHaveCount(0)
  })
}
