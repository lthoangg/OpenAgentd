// A saved key the provider rejects: a new session and Settings say so, still
// after a reload, and a request that works takes it back.
// Feature notes: ../../features/provider-auth-notice.md
export default async function rejectedKey(ctx) {
  // As in cooldown.mjs: the key points at the stub and goes when it ends.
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
  const label = `Work ${run}`
  const chip = page.getByRole("button", { name: /^Model .*Change/ })
  const picker = page.getByRole("dialog", { name: /^Model( and thinking)?$/ })
  const strip = page.getByText("9Router rejected your saved key, so router9:stub can't run.")
  const settings = page.getByRole("dialog", { name: "Settings" })
  const keyRow = settings.getByRole("list", { name: "9Router keys" }).getByRole("listitem").filter({ hasText: label })
  const pickStub = async () => {
    await newSessionInDemo()
    await chip.click()
    await picker.getByRole("searchbox", { name: "Search models" }).fill("router9:stub")
    await picker.getByRole("listbox", { name: "Models" }).getByRole("option").first().click()
    if (phone) await page.keyboard.press("Escape")
    await expect(picker).toBeHidden()
    await expect(chip).toHaveAccessibleName(/^Model router9:stub/)
  }

  await step("one 9Router key points at the stub: nothing to report", async () => {
    await removeKeys(api)
    await api("POST", "/settings/providers/router9/credentials", { label, extra: { ROUTER9_BASE_URL: modelUrl }, ...Object.fromEntries([["api_key", ["drive", "work"].join("-")]]) })
    await api("POST", "/settings/providers/router9/models", {})
    await pickStub()
    await expect(strip).toHaveCount(0)
  })

  await step("the provider rejects the key (drive:status 401)", async () => {
    await send(`drive:status 401 ${run}`)
    await expect(page.getByRole("group", { name: "The run stopped" })).toBeVisible()
  })

  await step("a new session on that model says so, and can still be sent", async () => {
    await pickStub()
    await expect(strip).toBeVisible()
    await expect(page.getByRole("button", { name: "Fix in Settings" })).toBeVisible()
  })

  await step("Settings says Key rejected, not Connected, after a reload too", async () => {
    await page.reload()
    if (phone) await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await settings.getByRole("button", { name: /^Model providers/ }).first().click()
    const row = settings.getByRole("button", { name: /^9Router/ })
    await expect(row).toContainText("Key rejected")
    await expect(row).not.toContainText("Connected")
    await row.click()
    await expect(keyRow).toContainText("9Router rejected this key. Replace it, or test it again.")
    await keyRow.scrollIntoViewIfNeeded()
  })

  await step("a message that works takes it back", async () => {
    await open("/")
    await pickStub()
    await expect(strip).toBeVisible()
    await send(`hello again ${run}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): hello again ${run}`)).toBeVisible()
    const { credentials } = await api("GET", "/settings/providers/router9/credentials")
    expect(credentials[0].status).toBe("ready")
    await pickStub()
    await expect(strip).toHaveCount(0)
  })
}
