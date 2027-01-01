// A signed-in account whose weekly usage window is used up says so in
// Settings → Models ("Weekly limit reached. Skipped until it resets in …"),
// before any request has failed: the pool still calls it ready. Opening
// Settings reads no usage; the account's Refresh does.
// Feature notes: ../../features/cooldown.md
export default async function usageLimit({ page, expect, step, open, run }) {
  const nowS = () => Math.floor(Date.now() / 1000)
  const spent = `spent-${run}@example.com`
  const fresh = `fresh-${run}@example.com`
  const account = (id, label, next) => ({
    id, label, disabled: false, kind: "oauth", hint: null, settings: {}, status: "ready", backup: false, next, cooldown_until: null, cooldown_reason: null,
  })
  // A plan with a 5-hour and a weekly window; `weekly` is the weekly window's percent.
  const usage = (weekly) => ({
    provider: "codex",
    updated_at: nowS(),
    limits: [{
      limit_id: "plan",
      plan_type: "plus",
      primary: { used_percent: 12, window_minutes: 300, resets_at: nowS() + 3600 },
      secondary: { used_percent: weekly, window_minutes: 10_080, resets_at: nowS() + 2 * 86_400 + 3 * 3600 },
    }],
  })
  const requests = []
  const settings = page.getByRole("dialog", { name: "Settings" })
  const accounts = settings.getByRole("list", { name: "ChatGPT accounts" })
  const row = (label) => accounts.getByRole("listitem").filter({ hasText: label })

  await step("two ChatGPT sign-ins, the first with its weekly window used up", async () => {
    // Precondition: a real sign-in needs the provider, so the provider list
    // gains two accounts and their usage answers come from here.
    await page.route("**/api/settings/providers", async (route) => {
      if (route.request().method() !== "GET") return route.continue()
      const response = await route.fetch()
      const body = await response.json()
      for (const p of body.providers) {
        if (p.id !== "codex") continue
        Object.assign(p, { is_configured: true, is_saved: true, is_reachable: true, stored_credentials: [account("cred_spent", spent, true), account("cred_fresh", fresh, false)] })
      }
      await route.fulfill({ response, json: body })
    })
    await page.route("**/api/settings/providers/codex/usage*", (route) => {
      const id = new URL(route.request().url()).searchParams.get("credential_id")
      requests.push(id)
      return route.fulfill({ json: usage(id === "cred_spent" ? 100 : 40) })
    })
    await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await settings.getByRole("button", { name: /^Model providers/ }).first().click()
    await settings.getByRole("button", { name: /^ChatGPT/ }).click()
    await expect(accounts.getByRole("listitem")).toHaveCount(2)
  })

  await step("opening Settings reads no usage: each account says so, and nothing is wrong yet", async () => {
    await expect(row(spent)).toContainText("Usage not checked yet. Press Refresh to read it.")
    await expect(row(fresh)).toContainText("Usage not checked yet. Press Refresh to read it.")
    await expect(row(spent)).toContainText("Used next")
    await expect(row(spent)).not.toContainText("limit reached")
    expect(requests).toEqual([])
    await row(fresh).scrollIntoViewIfNeeded()
  })

  await step("Refresh on the used-up account reads only that account", async () => {
    await row(spent).getByRole("button", { name: `Refresh usage for ${spent}` }).click()
    await expect(row(spent)).toContainText("100% used")
    await expect(row(fresh)).toContainText("Usage not checked yet.")
    expect(requests).toEqual(["cred_spent"])
    await row(fresh).getByRole("button", { name: `Refresh usage for ${fresh}` }).click()
    await expect(row(fresh)).toContainText("40% used")
  })

  await step("the used-up account says so in one sentence, and is no longer the next one", async () => {
    await expect(row(spent)).toContainText(/Weekly limit reached\. Skipped until it resets in 2d [23]h( \d+m)?\./)
    await expect(row(spent)).not.toContainText(/used next/i)
    await expect(row(fresh)).toContainText("Plus")
    await expect(row(fresh)).not.toContainText("limit reached")
    await row(spent).scrollIntoViewIfNeeded()
  })

  await step("the same rows in the dark theme", async () => {
    await page.emulateMedia({ colorScheme: "dark" })
    await expect(page.locator("html")).toHaveClass(/(^| )dark( |$)/)
    await row(fresh).scrollIntoViewIfNeeded()
  })

  await step("back to the light theme", async () => {
    await page.emulateMedia({ colorScheme: "light" })
    await expect(page.locator("html")).not.toHaveClass(/(^| )dark( |$)/)
    // A provider list still in flight when the browser closes is not a finding.
    await page.unrouteAll({ behavior: "ignoreErrors" })
  })
}
