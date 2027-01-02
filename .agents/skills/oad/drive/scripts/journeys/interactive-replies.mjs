// A settled assistant reply can expand a source, filter a shortlist, compare
// two rows and read a chart. The same fences in the user's own message stay
// code, and a block the renderer does not accept stays code too.
// Feature notes: ../../features/interactive-replies.md
export default async function interactiveReplies({ page, expect, step, phone, newSessionInDemo, send, run, history, sessionId, modelRequests }) {
  const fence = (data) => "```oad-ui\n" + JSON.stringify(data) + "\n```"
  const sources = {
    v: 1, kind: "sources", title: "References",
    sources: [{ title: "Handy notes", url: "https://handy.example/docs", excerpt: "Runs on this computer." }],
  }
  const compare = {
    v: 1, kind: "compare", title: "Voice apps",
    sources: [
      { title: "Handy site", url: "https://handy.example/" },
      { title: "VoiceInk site", url: "https://voiceink.example/" },
    ],
    fields: ["Price", "License"],
    filters: ["Free plan", "Open source"],
    items: [
      { name: "Handy", reason: "Local and free", matches: [1, 2], facts: [{ text: "Free", refs: [1] }, { text: "MIT", refs: [1] }] },
      { name: "Superwhisper", reason: "Has a free tier", matches: [1], facts: [{ text: "Free tier" }, null] },
      { name: "VoiceInk", reason: "Open source", matches: [2], facts: [null, { text: "GPL", refs: [2] }] },
    ],
  }
  const spend = {
    v: 1, kind: "line", title: "Spend", unit: "USD", labels: ["Mon", "Tue", "Wed"],
    series: [{ name: "Food", values: [1, null, 3] }, { name: "Transit", values: [2, 2, 2] }],
    sources: [],
  }
  const costs = {
    v: 1, kind: "bar", title: "Costs", unit: "USD", labels: ["Rent", "Food", "Bus"],
    series: [{ name: "Amount", values: [12, -4, null] }],
    sources: [],
  }
  const broken = { v: 1, kind: "sources", title: "Broken", sources: [] }
  const prompt = [
    `Answer first for ${run}. Handy is the one to try.`,
    fence(sources), fence(compare), fence(spend), fence(costs), fence(broken),
  ].join("\n\n")
  const transcript = page.getByLabel("Transcript")
  const bubble = page.locator("[data-user-bubble]")
  const section = (title) => transcript.locator("section").filter({ has: page.getByRole("heading", { name: title, exact: true }) })
  const shortlist = section("Voice apps")
  const trend = section("Spend")
  const bars = section("Costs")
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  await step("send an answer plus each block", async () => {
    expect(prompt.length).toBeLessThan(20000)
    await send(prompt)
    await expect(transcript.getByRole("heading", { name: "References", exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible()
  })

  await step("only the finished assistant reply activates", async () => {
    await expect(transcript.getByRole("heading", { name: "Voice apps", exact: true })).toBeVisible()
    await expect(transcript.getByRole("heading", { name: "Spend", exact: true })).toBeVisible()
    await expect(transcript.getByRole("heading", { name: "Costs", exact: true })).toBeVisible()
    await expect(transcript.getByRole("heading", { name: "Broken", exact: true })).toHaveCount(0)
    await expect(transcript.locator("code", { hasText: '"title":"Broken"' }).first()).toBeVisible()
    const expand = bubble.getByRole("button", { name: "Expand", exact: true })
    if (await expand.count()) await expand.click()
    // The user's own message is the fence text, not the interactive view.
    await expect(bubble.getByRole("heading")).toHaveCount(0)
    await expect(bubble.getByRole("button", { name: "Compare", exact: true })).toHaveCount(0)
    await expect(bubble).toContainText("```oad-ui")
    await expect(bubble).toContainText('"title":"Voice apps"')
  })

  await step("a source expands locally and names its real host", async () => {
    await transcript.locator("summary", { hasText: "Handy notes" }).click()
    await expect(transcript.locator("blockquote", { hasText: "Runs on this computer." })).toBeVisible()
    const link = transcript.getByRole("link", { name: "Handy notes", exact: true })
    await expect(link).toHaveAttribute("href", "https://handy.example/docs")
    await expect(link).toBeVisible()
  })

  await step("filters narrow the shortlist and All restores it", async () => {
    await shortlist.getByRole("button", { name: "Free plan", exact: true }).click()
    await expect(shortlist.getByText("2 of 3 match")).toBeVisible()
    await expect(shortlist.getByText("Superwhisper", { exact: true })).toBeVisible()
    await expect(shortlist.getByText("VoiceInk", { exact: true })).toHaveCount(0)
    await shortlist.getByRole("button", { name: "Open source", exact: true }).click()
    await expect(shortlist.getByText("VoiceInk", { exact: true })).toBeVisible()
    await expect(shortlist.getByText("Superwhisper", { exact: true })).toHaveCount(0)
    await shortlist.getByRole("button", { name: "All", exact: true }).click()
    await expect(shortlist.getByText("3 options")).toBeVisible()
    if (phone) expect((await shortlist.getByRole("button", { name: "Free plan", exact: true }).boundingBox()).height).toBeGreaterThanOrEqual(44)
  })

  await step("compare two rows, change one, then drop the table when a filter hides it", async () => {
    await shortlist.getByRole("button", { name: "Compare", exact: true }).click()
    await shortlist.getByRole("combobox", { name: "Second option" }).selectOption({ label: "VoiceInk" })
    await expect(shortlist.getByRole("cell", { name: /GPL/ })).toBeVisible()
    const source = shortlist.getByRole("link", { name: /VoiceInk site/ })
    await expect(source).toHaveAttribute("href", "https://voiceink.example/")
    await expect(source).toContainText("voiceink.example")
    await shortlist.getByRole("button", { name: "Free plan", exact: true }).click()
    await expect(shortlist.getByRole("table")).toHaveCount(0)
    await expect(shortlist.getByText("Superwhisper", { exact: true })).toBeVisible()
    await shortlist.getByRole("button", { name: "All", exact: true }).click()
  })

  await step("a chart point and the table agree, by touch and by arrow", async () => {
    const mon = trend.getByRole("button", { name: "Mon, Food 1 USD, Transit 2 USD" })
    await mon.click()
    await expect(trend.getByRole("status")).toHaveText("Mon: Food 1 USD, Transit 2 USD")
    await mon.press("ArrowRight")
    await expect(trend.getByRole("status")).toHaveText("Tue: Food missing, Transit 2 USD")
    const outline = await trend.getByRole("button", { name: "Tue, Food missing, Transit 2 USD" }).evaluate((el) => getComputedStyle(el).outlineWidth)
    expect(outline).toBe("2px")
    await trend.getByRole("button", { name: "Table", exact: true }).click()
    await expect(trend.getByRole("table")).toBeVisible()
    await expect(trend.getByRole("status")).toHaveText("Tue: Food missing, Transit 2 USD")
  })

  await step("a bar selects the same way and shares the table", async () => {
    await bars.getByRole("button", { name: "Rent, Amount 12 USD" }).click()
    await expect(bars.getByRole("status")).toHaveText("Rent: Amount 12 USD")
    await bars.getByRole("button", { name: "Table", exact: true }).click()
    await expect(bars.getByRole("table")).toBeVisible()
    await expect(bars.getByRole("status")).toHaveText("Rent: Amount 12 USD")
  })

  await step("at 390 by 844 the blocks stay on screen", async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(transcript.getByRole("heading", { name: "Voice apps", exact: true })).toBeVisible()
    expect(await fits()).toBeLessThanOrEqual(1)
  })

  await step("at 320 wide the blocks stay on screen", async () => {
    await page.setViewportSize({ width: 320, height: 700 })
    await expect(transcript.getByRole("heading", { name: "Spend", exact: true })).toBeVisible()
    expect(await fits()).toBeLessThanOrEqual(1)
  })

  await step("at 200 percent text the blocks stay on screen", async () => {
    await page.evaluate(() => { document.documentElement.style.fontSize = "32px" })
    const size = await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)
    expect(size).toBe("32px")
    await expect(shortlist.getByRole("button", { name: "All", exact: true })).toBeVisible()
    expect(await fits()).toBeLessThanOrEqual(1)
  })

  await step("the window is back to its own size", async () => {
    await page.evaluate(() => { document.documentElement.style.fontSize = "" })
    await page.setViewportSize(phone ? { width: 402, height: 874 } : { width: 1440, height: 900 })
    await expect(transcript.getByRole("heading", { name: "Costs", exact: true })).toBeVisible()
  })

  if (!phone) {
    await step("Full detail keeps the same blocks", async () => {
      await page.keyboard.press("ControlOrMeta+,")
      const settings = page.getByRole("dialog", { name: "Settings" })
      await settings.getByRole("button", { name: "Session view" }).or(settings.getByRole("link", { name: "Session view" })).first().click()
      await settings.getByRole("radiogroup", { name: "Detail" }).getByRole("radio", { name: "Full", exact: true }).click()
      await page.keyboard.press("Escape")
      await expect(settings).toHaveCount(0)
      await expect(transcript.getByRole("heading", { name: "Voice apps", exact: true })).toBeVisible()
      await shortlist.getByRole("button", { name: "Open source", exact: true }).click()
      await expect(shortlist.getByText("2 of 3 match")).toBeVisible()
    })
  }

  await step("a filter still works with the network off", async () => {
    await page.context().setOffline(true)
    await shortlist.getByRole("button", { name: "All", exact: true }).click()
    await expect(shortlist.getByText("3 options")).toBeVisible()
    await page.context().setOffline(false)
  })

  await step("one turn was stored and the model was asked once", async () => {
    const lead = await history(sessionId())
    expect(lead.messages.map((message) => message.role)).toEqual(["user", "assistant"])
    const asked = modelRequests().filter((request) => request.stream && String(request.answer).includes(`Answer first for ${run}`))
    expect(asked).toHaveLength(1)
  })

  await step("a reply whose view cannot load stays copyable source", async () => {
    await page.route(/RichReply/, (route) => route.abort())
    await page.reload({ waitUntil: "load" })
    await expect(transcript.getByText(`Stub reply (chat): Answer first for ${run}`)).toBeVisible()
    await expect(transcript.getByRole("heading", { name: "Voice apps", exact: true })).toHaveCount(0)
    await expect(transcript.locator("code", { hasText: "Voice apps" }).first()).toBeVisible()
  })
}
