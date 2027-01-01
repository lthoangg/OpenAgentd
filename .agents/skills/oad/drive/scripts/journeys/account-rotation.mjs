// Five keys of one provider, one of them a backup: each new session starts on
// the next key and stays on it, the backup answers only while the other four
// are limited, and the session leaves it once they are ready again.
// Feature notes: ../../features/account-rotation.md
export default async function accountRotation(ctx) {
  // As in the cooldown journey: no 9Router "stub" is left for later journeys.
  try {
    await journey(ctx)
  } finally {
    await removeKeys(ctx.api)
  }
}

async function removeKeys(api) {
  const { credentials } = await api("GET", "/settings/providers/router9/credentials")
  for (const c of credentials) await api("DELETE", `/settings/providers/router9/credentials/${c.id}`)
}

async function journey({ page, expect, step, phone, api, newSessionInDemo, send, open, run, modelUrl }) {
  const SECONDS = 20
  const main = [1, 2, 3, 4].map((n) => `Key ${n} ${run}`)
  const spare = `Spare ${run}`
  const chip = page.getByRole("button", { name: /^Model .*Change/ })
  const picker = page.getByRole("dialog", { name: /^Model( and thinking)?$/ })
  const accountPart = page.getByRole("button", { name: /^Account .*Change$/ })
  const transcript = page.getByLabel("Transcript")
  const settings = page.getByRole("dialog", { name: "Settings" })
  const rotation = settings.getByRole("list", { name: "9Router keys" })
  const backups = settings.getByRole("list", { name: "9Router backup keys" })
  const row = (list, label) => list.getByRole("listitem").filter({ hasText: label })

  const onAccount = async (label) => {
    if (phone) await expect(chip).toHaveAccessibleName(new RegExp(`account ${label}\\.`))
    else await expect(accountPart).toHaveAccessibleName(`Account ${label}. Change`)
  }
  const ask = async (text) => {
    await send(text)
    await expect(transcript.getByText(`Stub reply (chat): ${text}`)).toBeVisible()
  }
  const newSession = async () => {
    await newSessionInDemo()
    await chip.click()
    await picker.getByRole("searchbox", { name: "Search models" }).fill("router9:stub")
    await picker.getByRole("listbox", { name: "Models" }).getByRole("option").first().click()
    if (phone) await page.keyboard.press("Escape")
    await expect(picker).toBeHidden()
    await expect(chip).toHaveAccessibleName(/^Model router9:stub/)
  }
  const openKeys = async () => {
    // A phone's Settings button is on the home screen, not in a session.
    if (phone) await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await settings.getByRole("button", { name: /^Model providers/ }).first().click()
    await settings.getByRole("button", { name: /^9Router/ }).click()
    await expect(rotation).toBeVisible()
  }

  await step("five keys start out in one rotation", async () => {
    await removeKeys(api)
    // The stub limits the keys whose name starts with drive-limited.
    const add = (label, key) => api("POST", "/settings/providers/router9/credentials", { label, extra: { ROUTER9_BASE_URL: modelUrl }, ...Object.fromEntries([["api_key", key]]) })
    for (const [i, label] of main.entries()) await add(label, ["drive", "limited", i + 1].join("-"))
    await add(spare, ["drive", "spare"].join("-"))
    await api("POST", "/settings/providers/router9/models", {})
    await open("/")
    await openKeys()
    await expect(settings.getByRole("heading", { name: "In rotation" })).toBeVisible()
    await expect(rotation.getByRole("listitem")).toHaveCount(5)
    await expect(row(rotation, main[0])).toContainText("Used next")
    await expect(backups).toHaveCount(0)
  })

  await step("Use as backup moves the fifth key to its own group", async () => {
    await settings.getByRole("button", { name: `More actions for ${spare}` }).click()
    await page.getByRole(phone ? "button" : "menuitem", { name: "Use as backup" }).click()
    await expect(row(backups, spare)).toBeVisible()
    await expect(rotation.getByRole("listitem")).toHaveCount(4)
    const { credentials } = await api("GET", "/settings/providers/router9/credentials")
    expect(credentials.filter((c) => c.backup).map((c) => c.label)).toEqual([spare])
    await backups.scrollIntoViewIfNeeded()
  })

  for (const [i, label] of [...main, main[0]].entries()) {
    await step(`session ${i + 1} starts on key ${(i % 4) + 1}`, async () => {
      await newSession()
      await onAccount(label)
      await ask(`rotation ${i + 1} ${run}`)
      await onAccount(label)
    })
  }

  await step("its next message stays on the same key", async () => {
    await ask(`rotation stays ${run}`)
    await onAccount(main[0])
  })

  await step("all four keys limited: the backup answers", async () => {
    await ask(`drive:limit ${SECONDS} ${run}`)
    await onAccount(spare)
  })

  const session = page.url()

  await step("Settings shows the four limited and the backup next", async () => {
    await openKeys()
    for (const label of main) await expect(row(rotation, label)).toContainText(/Rate limited\. Skipped until it resets in \d+s/)
    await expect(row(backups, spare)).toContainText("Used next")
    await expect(row(backups, spare)).toContainText("Used until a key in rotation resets.")
    await backups.scrollIntoViewIfNeeded()
  })

  await step("the four are ready again: the session leaves the backup", async () => {
    for (const label of main) await expect(row(rotation, label)).not.toContainText("Rate limited", { timeout: (SECONDS + 15) * 1000 })
    await expect(row(backups, spare)).not.toContainText("Used next")
    await page.goto(session)
    await ask(`rotation back ${run}`)
    const name = await (phone ? chip : accountPart).getAttribute("aria-label")
    expect(main.some((label) => name.includes(label)), name).toBe(true)
  })
}
