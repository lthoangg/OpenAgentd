// Images and videos from another site load only after a click: nothing goes
// to the other host before it, one request after it, at both widths, by
// keyboard as well as the pointer.
// Feature notes: ../../features/remote-media.md
export default async function remoteMedia({ page, expect, step, phone, newSessionInDemo, send, run, demo }) {
  // The other "site": a port nothing listens on, so a request that gets
  // there is recorded but never answered.
  const remote = "http://127.0.0.1:9"
  const hits = []
  page.on("request", (r) => {
    if (r.url().startsWith(`${remote}/`)) hits.push(r.url())
  })
  const chart = `${remote}/chart-${run}.png`
  const clip = `${remote}/clip-${run}.mp4`

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  await step("a reply pointing at another site shows placeholders, and nothing is fetched", async () => {
    await send(`show me ![chart](${chart}) and a clip ![clip](${clip})`)
    // The reply came in: its markdown image names are the placeholders below.
    await expect(page.getByLabel("Transcript").getByText("Stub reply (chat): show me", { exact: false })).toBeVisible()
    await expect(page.getByRole("main").getByText(`Image from 127.0.0.1: chart`)).toBeVisible()
    await expect(page.getByRole("main").getByText(`Video from 127.0.0.1: clip`)).toBeVisible()
    expect(await page.locator(`img[src^="${remote}/"]`).count()).toBe(0)
    expect(hits).toEqual([])
  })

  await step("Load image fetches that one item, and the video stays a placeholder", async () => {
    await page.getByRole("button", { name: "Load image" }).click()
    await expect.poll(() => hits.length).toBe(1)
    expect(hits[0]).toBe(chart)
    await expect(page.getByRole("main").getByText(`Video from 127.0.0.1: clip`)).toBeVisible()
    expect(hits).toEqual([chart])
  })

  await step("the keyboard loads the video the same way", async () => {
    const loadVideo = page.getByRole("button", { name: "Load video" })
    await loadVideo.focus()
    await page.keyboard.press("Enter")
    await expect.poll(() => hits.length).toBe(2)
    expect(hits[1]).toBe(clip)
  })

  await step("the next message leaves both loaded: nothing asks again", async () => {
    await send(`thanks ${run}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): thanks ${run}`)).toBeVisible()
    await expect(page.getByRole("button", { name: /^Load (image|video)$/ })).toHaveCount(0)
    expect(hits.filter((url) => url !== chart && url !== clip)).toEqual([])
    hits.length = 2 // the redraw may fetch the same two again; nothing listens, so no cache holds them
  })

  await step("a workspace image still loads at once, with no placeholder", async () => {
    // A real file, so the image loads instead of ending in the broken one.
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")
    const { mkdirSync, writeFileSync } = await import("node:fs")
    mkdirSync(`${demo}/shots`, { recursive: true })
    writeFileSync(`${demo}/shots/diagram.png`, png)
    await send(`now show ![local](shots/diagram.png)`)
    await expect(page.getByRole("main").getByText("Stub reply (chat): now show", { exact: false })).toBeVisible()
    const img = page.getByLabel("Transcript").locator(`img[src*="/media/shots/diagram.png"]`)
    await expect(img).toBeVisible()
    // It was fetched at once: no click, and nothing went to the other host.
    expect(hits).toHaveLength(2)
    // Leave the demo repo as the journey found it.
    const { rmSync } = await import("node:fs")
    rmSync(`${demo}/shots`, { recursive: true, force: true })
  })
}
