// A provider with two keys: the first is rate-limited, the turn moves on to
// the second, and the first turns back to ready by itself when its cooldown
// ends, in the run picker and in Settings, with no reload.
// Feature notes: ../../features/cooldown.md
export default async function cooldown(ctx) {
  // The keys point at the stub, so a 9Router "stub" would sit beside every
  // other provider's in the model picker of the journeys that run after this
  // one. They go when it ends, whether it passed or not.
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
  const SECONDS = 6
  // The cooldown is Retry-After plus the backend's clock-skew buffer, and the
  // list is read again a second after it ends.
  const RECOVERY = { timeout: (SECONDS + 15) * 1000 }
  const limited = `Limited ${run}`
  const spare = `Spare ${run}`
  // On a desktop the chip's parts each open a menu (Model, Account); a
  // phone's chip opens one sheet with a tab per menu.
  const chip = page.getByRole("button", { name: /^Model .*Change/ })
  const picker = page.getByRole("dialog", { name: /^Model( and thinking)?$/ })
  const accountPart = page.getByRole("button", { name: /^Account .*Change$/ })
  const accountMenu = phone ? picker : page.getByRole("dialog", { name: "Account" })
  const accounts = accountMenu.getByRole("radiogroup", { name: "9Router account" })
  const openAccounts = async () => {
    await (phone ? chip : accountPart).click()
    if (phone) await picker.getByRole("tab", { name: /^Account/ }).click()
    await expect(accounts).toBeVisible()
  }
  const settings = page.getByRole("dialog", { name: "Settings" })
  const keys = settings.getByRole("list", { name: "9Router keys" })
  const keyRow = (label) => keys.getByRole("listitem").filter({ hasText: label })

  await step("two 9Router keys point at the stub", async () => {
    // Precondition: only this run's keys, the one the stub limits first.
    await removeKeys(api)
    const extra = { ROUTER9_BASE_URL: modelUrl }
    // The stub limits the key named drive-limited (see stub_model.py).
    const add = (label, key) => api("POST", "/settings/providers/router9/credentials", { label, extra, ...Object.fromEntries([["api_key", key]]) })
    await add(limited, ["drive", "limited"].join("-"))
    await add(spare, ["drive", "spare"].join("-"))
    await api("POST", "/settings/providers/router9/models", {})
    await newSessionInDemo()
  })

  await step("pick 9Router's stub: its account menu lists both keys", async () => {
    await chip.click()
    await picker.getByRole("searchbox", { name: "Search models" }).fill("router9:stub")
    // A click picks the model; the desktop menu closes, a phone's sheet stays open.
    await picker.getByRole("listbox", { name: "Models" }).getByRole("option").first().click()
    if (phone) await page.keyboard.press("Escape")
    await expect(picker).toBeHidden()
    await expect(chip).toHaveAccessibleName(/^Model router9:stub/)
    await openAccounts()
    await expect(accounts.getByRole("radio")).toHaveCount(2)
    await page.keyboard.press("Escape")
    await expect(accounts).toHaveCount(0)
  })

  await step("the first key is rate-limited: the turn goes on with the second", async () => {
    await send(`drive:limit ${SECONDS} ${run}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): drive:limit ${SECONDS} ${run}`)).toBeVisible()
    // The chip names the account in use.
    if (phone) await expect(chip).toHaveAccessibleName(new RegExp(`account ${spare}\\.`))
    else await expect(accountPart).toHaveAccessibleName(`Account ${spare}. Change`)
  })

  await step("the account menu says the first key is cooling down", async () => {
    await send("/account")
    await expect(accounts).toBeVisible()
    await expect(accounts.getByRole("radio", { name: new RegExp(limited) })).toContainText("Cooling down")
    await expect(accounts.getByRole("radio", { name: new RegExp(spare) })).not.toContainText("Cooling down")
  })

  await step("left open, the account menu drops Cooling down when the cooldown ends", async () => {
    await expect(accounts.getByRole("radio", { name: new RegExp(limited) })).not.toContainText("Cooling down", RECOVERY)
  })

  await step("lock the session to the first key", async () => {
    await accounts.getByRole("radio", { name: new RegExp(limited) }).click()
    // A pick closes the desktop menu, as a native menu does; a phone's sheet
    // stays open until dismissed. The chip names the locked key.
    if (phone) {
      await expect(accounts.getByRole("radio", { name: new RegExp(limited) })).toBeChecked()
      await page.keyboard.press("Escape")
    }
    await expect(accounts).toHaveCount(0)
    if (!phone) await expect(accountPart).toContainText(limited)
  })

  await step("limited again: Settings shows the countdown", async () => {
    const again = `drive:limit ${SECONDS} again ${run}`
    await send(again)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): ${again}`)).toBeVisible()
    // A phone's Settings button is on the home screen, not in a session.
    if (phone) await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await settings.getByRole("button", { name: /^Model providers/ }).first().click()
    await settings.getByRole("button", { name: /^9Router/ }).click()
    await expect(keyRow(limited)).toContainText(/Rate-limited · resets in \d+s/)
    await expect(keyRow(spare)).toContainText("Ready")
  })

  await step("left open, Settings shows the first key Ready when the cooldown ends", async () => {
    await expect(keyRow(limited)).not.toContainText("Rate-limited", RECOVERY)
    await expect(keyRow(limited)).toContainText("Ready")
  })

  // DESIGN.md → Long lists are rows: the provider list is the one frame. A
  // text field keeps its own border (the element, or the box right around it).
  const models = settings.getByRole("button", { name: /^Models · \d+ available/ })
  const framed = () => settings.locator('[data-provider="router9"]').evaluate((row) => [...row.querySelectorAll("*")].filter((el) => el.classList.contains("border") && !el.matches("input, textarea, select") && !el.querySelector(":scope > input, :scope > textarea")).map((el) => `${el.tagName.toLowerCase()}.${el.getAttribute("class")}`))

  await step("the open provider is rows in one frame: keys, then its models", async () => {
    await models.click()
    // The filter box only shows from 11 models, and the stub lists fewer.
    await expect(models).toHaveAttribute("aria-expanded", "true")
    expect(await framed()).toEqual([])
    await keys.scrollIntoViewIfNeeded()
  })

  await step("the same rows in the dark theme", async () => {
    await page.emulateMedia({ colorScheme: "dark" })
    await expect(page.locator("html")).toHaveClass(/(^| )dark( |$)/)
    await models.scrollIntoViewIfNeeded()
  })

  await step("back to the light theme", async () => {
    await page.emulateMedia({ colorScheme: "light" })
    await expect(page.locator("html")).not.toHaveClass(/(^| )dark( |$)/)
  })

  await step("with one key left, the account menu still opens and shows it alone", async () => {
    const { credentials } = await api("GET", "/settings/providers/router9/credentials")
    for (const c of credentials.filter((c) => c.label === spare)) await api("DELETE", `/settings/providers/router9/credentials/${c.id}`)
    // A reload reads the providers again, without the deleted key.
    await page.reload()
    await newSessionInDemo()
    await chip.click()
    await picker.getByRole("searchbox", { name: "Search models" }).fill("router9:stub")
    await picker.getByRole("listbox", { name: "Models" }).getByRole("option").first().click()
    if (phone) await page.keyboard.press("Escape")
    await expect(picker).toBeHidden()
    await openAccounts()
    await expect(accounts.getByRole("radio")).toHaveCount(1)
    await expect(accounts.getByRole("radio", { name: new RegExp(limited) })).toBeChecked()
    // Nowhere to move on to: no note about the next account.
    await expect(accountMenu).not.toContainText("moves")
  })
}
