// The hosted model on the first-run card: signed out it runs the sign-in on
// the card itself and then chooses the model; signed in it asks the serving
// endpoint, and only a catalog with a model gets the offer; a service that
// does not answer says so and offers Retry; an account without access gets
// the waitlist and Check again; every other way in stays.
// In Settings the card is Connected only once its endpoint listed models for
// the account, and Refresh asks for access again, both ways. Another
// provider's run that stops says why once, in the composer's place, with no
// Copy details there (the hosted refusals add it; web tests); Reply in chat
// gives the box back and the transcript then says it.
// The drive backend has no account and no endpoint, so the page's providers
// list and the hosted model's three calls are answered here (the real app draws
// the card); the server side is covered by cloud_hosted_model_e2e, and the
// hosted model's own stop cards (access ended, allowance used up) by the web
// tests: a turn on it needs a model token from a signed-in account. The model
// ids are arbitrary: the card never shows one.
// Feature notes: ../../features/hosted-model.md
import { ME, SIGNING_IN, cloudStandIn, connected, openAccountDevices } from "../cloud-stand-in.mjs"

export default async function hostedModel(ctx) {
  const { page, expect, step, newSessionInDemo, setDefaultModel, phone, open, send, run } = ctx
  // The account is the Cloud stand-in's: a hosted model scope exists only while it is connected.
  const cloud = await cloudStandIn(page)
  const account = { A: "AAAA 0001", B: "BBBB 0002" }
  const used = { [account.A]: 20, [account.B]: 60 }
  const scopeNow = () => (cloud.status.state === "connected" ? cloud.status.fingerprint : null)
  const fixture = { id: "agentd", label: "Hosted fixture", description: "", kind: "account", credentials: [], saved_credentials: {}, env_var: "", env_vars: [], oauth_command: "", docs_url: "", is_saved: false, cached_models: [], visible_models: [], is_disconnected: false, public_access: false, stored_credentials: [], env_pinned: false }
  const state = { answer: "ready", calls: [], usageCalls: [] }
  await page.route(/\/api\/settings\/providers(\/agentd\/(models))?$/, async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^.*\/api/, "")
    state.calls.push(`${request.method()} ${path}`)
    if (path.endsWith("/models")) {
      const models = state.answer === "ready" ? ["any-id-the-endpoint-uses"] : []
      return route.fulfill({ json: { provider: fixture.id, models, source: "provider", state: state.answer } })
    }
    const real = await (await route.fetch()).json()
    const scope = scopeNow()
    // Like the server: models are kept for the signed-in account once its endpoint listed some.
    const listed = scope !== null && state.answer === "ready"
    const entry = { ...fixture, is_configured: scope !== null, hosted_account: scope, cached_models: listed ? ["any-id-the-endpoint-uses"] : [] }
    return route.fulfill({ json: { ...real, providers: [...real.providers.filter((p) => p.id !== fixture.id), entry] } })
  })
  // The allowance is the account's: a reading asked for another scope is refused.
  await page.route(/\/api\/settings\/providers\/agentd\/usage/, (route) => {
    const scope = new URL(route.request().url()).searchParams.get("credential_id")
    state.usageCalls.push(scope)
    if (scope === null || scope !== scopeNow()) return route.fulfill({ status: 404, json: { detail: "usage_credentials" } })
    const window = { used_percent: used[scope], window_minutes: 300, resets_at: Math.floor(Date.now() / 1000) + 2 * 3600 }
    // A one-time allowance after the windows: A's is 12 days in, B's not started.
    const now = Math.floor(Date.now() / 1000)
    const started = scope === account.A
    const month = {
      limit_id: "beta-2026-12",
      limit_name: "Free month",
      primary: { used_percent: started ? 38 : 0, window_minutes: null, resets_at: null },
      tokens: started ? { total: 100_000_000, used: 38_000_000, left: 62_000_000 } : { total: 100_000_000, used: 0, left: 100_000_000 },
      days: 30,
      period_start_at: started ? now - 12 * 86_400 : null,
      period_end_at: started ? now + 18 * 86_400 + 60 : null,
    }
    return route.fulfill({ json: { provider: fixture.id, limits: [{ limit_id: "hosted", limit_name: "Hosted model", primary: window }, month], updated_at: now } })
  })
  await page.route(/\/api\/settings\/default-model$/, (route) => {
    state.calls.push("POST /settings/default-model")
    return route.fulfill({ json: { provider_model: "agentd:any-id-the-endpoint-uses", set: true } })
  })
  const option = page.getByTestId("hosted-model-option")

  try {
    let said = ""
    await step("another provider's run that stops says why once, in the composer's place", async () => {
      await newSessionInDemo()
      await send(`drive:status 400 ${run}`)
      const stopped = page.getByRole("group", { name: "The run stopped" })
      await expect(stopped).toBeVisible()
      said = (await stopped.locator(".font-semibold").first().innerText()).trim()
      await expect(page.getByText(said, { exact: true })).toHaveCount(1)
      await expect(stopped.getByRole("button", { name: "Copy details" })).toHaveCount(0)
      await expect(stopped.getByRole("button", { name: "Retry" })).toBeVisible()
    })

    await step("Reply in chat gives the box back, and the transcript says what stopped the run", async () => {
      await page.getByRole("group", { name: "The run stopped" }).getByRole("button", { name: "Reply in chat" }).click()
      await expect(page.getByRole("group", { name: "The run stopped" })).toHaveCount(0)
      await expect(page.getByRole("textbox", { name: "Message input" })).toBeVisible()
      await expect(page.getByText(said, { exact: true })).toHaveCount(1)
    })

    const defaults = () => state.calls.filter((c) => /default-model/.test(c)).length
    const steps = page.locator("[data-account-setup]")

    await step("signed out, the card offers the free model with one sign-in, and every other way in is still there", async () => {
      setDefaultModel(null)
      await newSessionInDemo()
      await expect(option.getByRole("heading", { name: "OpenAgentd free model" })).toBeVisible()
      await expect(option.getByText("No API key or card. Needs an invited account.")).toBeVisible()
      await expect(page.getByRole("button", { name: "Anthropic", exact: true })).toBeVisible()
      expect(state.calls.some((c) => c.endsWith("/models"))).toBe(false)
    })

    await step("the sign-in steps take the card's place", async () => {
      cloud.on["POST /login"] = () => ({ ...SIGNING_IN, fingerprint: account.A })
      await option.getByRole("button", { name: "Sign in with Google" }).click()
      await expect(steps.getByRole("heading", { name: "Finish signing in in your browser" })).toBeVisible()
      await expect(page.getByRole("button", { name: "Anthropic", exact: true })).toHaveCount(0)
      await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0)
    })

    await step("a new account saves its recovery code there", async () => {
      cloud.status = { state: "recovery", code: "AAAA-BBBB-CCCC-DDDD", check: [2, 4] }
      await expect(steps.getByRole("heading", { name: "Save your recovery code" })).toBeVisible({ timeout: 15_000 })
    })

    await step("signed in, the free model is chosen with no other press", async () => {
      cloud.on["POST /recovery"] = () => connected({ fingerprint: account.A })
      await steps.getByRole("button", { name: "I saved it" }).click()
      await steps.getByLabel("Type group 2").fill("BBBB")
      await steps.getByLabel("Type group 4").fill("DDDD")
      await steps.getByRole("button", { name: "Confirm" }).click()
      await expect.poll(defaults).toBe(1)
      await expect(option.getByText("any-id-the-endpoint-uses")).toHaveCount(0)
    })

    await step("a service that does not answer: the account is ready, with Retry, not a denial", async () => {
      state.answer = "unreachable"
      await newSessionInDemo()
      await expect(option.getByText("Couldn't reach the free model. Your account is ready.")).toBeVisible()
      await expect(option.getByRole("button", { name: "Join the waitlist" })).toHaveCount(0)
    })

    await step("signed in without access: says it is not open yet, with the waitlist and Check again", async () => {
      state.answer = "unavailable"
      await option.getByRole("button", { name: "Retry" }).click()
      await expect(option.getByText("You're signed in. Free access isn't open for this account yet")).toBeVisible()
      await expect(option.getByRole("button", { name: "Join the waitlist" })).toBeVisible()
      await expect(page.getByRole("button", { name: "Anthropic", exact: true })).toBeVisible()
    })

    await step("access given: Check again finds it, and Use free model makes it the default", async () => {
      state.answer = "ready"
      const before = defaults()
      await option.getByRole("button", { name: "Check again" }).click()
      await expect(option.getByText("No API key needed.")).toBeVisible()
      await option.getByRole("button", { name: "Use free model" }).click()
      await expect.poll(defaults).toBe(before + 1)
    })

    // Settings → Model providers, the way a person opens it at either width.
    const dialog = page.getByRole("dialog", { name: "Settings" })
    const pageRow = (name) => dialog.getByRole("button", { name: new RegExp(`^${name}(?![\\w])`) }).first()
    // On a phone an open provider is a page of its own, one Back above the list's.
    const toList = async () => {
      if (!phone) return
      const fromCard = dialog.getByRole("button", { name: "Back to Model providers" })
      if (await fromCard.isVisible()) await fromCard.click()
      await dialog.getByRole("button", { name: "Back to Settings" }).click()
    }
    const openProviders = async () => {
      await pageRow("Model providers").click()
      await expect(dialog.getByRole("heading", { level: 1, name: "Model providers" })).toBeVisible()
    }
    // Connected, the card is listed; signed out it is one of the providers to add.
    // Each waits for the list to say so: a list read again after an account
    // change shows the last one's for a moment, and a click there is lost.
    const openCard = async (signedIn) => {
      if (signedIn) {
        await dialog.getByRole("region", { name: /^Connected/ }).getByRole("button", { name: /^Hosted fixture/ }).click()
        return
      }
      const filter = dialog.getByRole("searchbox", { name: /^Filter/ })
      await filter.fill("Hosted fixture")
      const row = dialog.getByRole("region", { name: /^Add a provider/ }).getByRole("button", { name: /^Hosted fixture/ })
      // A card that was open when it changed lists stays open.
      if ((await row.getAttribute("aria-expanded")) !== "true") await row.click()
    }
    const refreshUsage = () => dialog.getByRole("button", { name: "Refresh usage for Hosted fixture" })

    await step("Settings shows the account's allowance and when it resets, read only when asked", async () => {
      await page.keyboard.press("Escape")
      await open("/")
      await page.getByRole("button", { name: "Settings", exact: true }).click()
      await openProviders()
      await openCard(true)
      await expect(dialog.getByText("Usage not checked yet. Press Refresh to read it.")).toBeVisible()
      expect(state.usageCalls).toEqual([])
      await refreshUsage().click()
      await expect(dialog.getByText("20% used")).toBeVisible()
      await expect(dialog.getByText(/resets in/i).first()).toBeVisible()
      await expect(dialog.getByText("About 62M of 100M tokens left")).toBeVisible()
      await expect(dialog.getByText("Ends in 18d")).toBeVisible()
      expect(state.usageCalls).toEqual([account.A])
    })

    await step("the composer names the OpenAgentd account beside the model, and /account shows its tokens left", async () => {
      await page.keyboard.press("Escape")
      setDefaultModel("agentd:any-id-the-endpoint-uses")
      await newSessionInDemo()
      if (phone) await expect(page.getByRole("button", { name: /^Model .*Change/ })).toHaveAccessibleName(/account OpenAgentd account\./)
      else await expect(page.getByRole("button", { name: /^Account .*Change$/ })).toHaveAccessibleName("Account OpenAgentd account. Change")
      await send("/account")
      const row = page.getByRole("radiogroup", { name: "Hosted fixture account" }).getByRole("radio", { name: /OpenAgentd account/ })
      await expect(row).toContainText("62M of 100M left")
      await expect(row).toContainText("5h 20%")
      expect(state.usageCalls.every((scope) => scope === account.A)).toBe(true)
      await page.keyboard.press("Escape")
      setDefaultModel(null)
      // Back where the next step starts: Settings → Model providers.
      await open("/")
      await page.getByRole("button", { name: "Settings", exact: true }).click()
      await openProviders()
    })

    await step("signing out of the account takes its reading away at once", async () => {
      await toList()
      await dialog.getByRole("button", { name: /^Account devices(?![\w])/ }).first().click()
      cloud.devices = [ME]
      cloud.on["POST /logout"] = () => ({ state: "guest", notice: "signed_out" })
      await dialog.getByRole("button", { name: "Sign out" }).click()
      const confirm = page.getByRole("dialog", { name: "Sign out of your account?" })
      if (await confirm.isVisible().catch(() => false)) {
        await confirm.getByRole("checkbox", { name: "I have my recovery code" }).click()
        await confirm.getByRole("button", { name: "Sign out anyway" }).click()
      }
      await expect(dialog.getByText("Signed out. Local sessions and settings are unchanged.")).toBeVisible()
      await toList()
      await openProviders()
      await openCard(false)
      await expect(dialog.getByText("20% used")).toHaveCount(0)
      await expect(dialog.getByText("Needs an OpenAgentd account with access to the beta.")).toBeVisible()
    })

    await step("another account signs in: it starts with no reading and gets its own allowance", async () => {
      await toList()
      await dialog.getByRole("button", { name: /^Account devices(?![\w])/ }).first().click()
      cloud.on["POST /login"] = () => ({ state: "signing_in", user_code: "WDJB-MJHT", url: "https://account.openagentd.dev/device", fingerprint: account.B, expires_in: 600 })
      await dialog.getByRole("button", { name: "Sign in", exact: true }).click()
      cloud.status = connected({ fingerprint: account.B })
      await expect(dialog.getByText(/Signed in to your account/)).toBeVisible({ timeout: 15_000 })
      await toList()
      await openProviders()
      await openCard(true)
      await expect(dialog.getByText("Usage not checked yet. Press Refresh to read it.")).toBeVisible()
      await expect(dialog.getByText("20% used")).toHaveCount(0)
      await refreshUsage().click()
      await expect(dialog.getByText("60% used")).toBeVisible()
      await expect(dialog.getByText("30 days from your first request")).toBeVisible()
      expect([...new Set(state.usageCalls)]).toEqual([account.A, account.B])
    })

    const connectedRow = () => dialog.getByRole("region", { name: /^Connected/ }).getByRole("button", { name: /^Hosted fixture/ })
    const noAccess = dialog.getByText("This account doesn't have access to the hosted model.")
    // On a phone the open card is a page of its own, so the list is one Back away.
    const backToProviders = async () => { if (phone) await dialog.getByRole("button", { name: "Back to Model providers" }).click() }
    await step("access ends: Refresh says so at once, and the card leaves Connected", async () => {
      state.answer = "unavailable"
      await refreshUsage().click()
      if (phone) await expect(noAccess).toBeVisible()
      await backToProviders()
      await expect(connectedRow()).toHaveCount(0)
      await openCard(false)
      await expect(noAccess).toBeVisible()
    })

    await step("access given again: Refresh finds it, and the card is Connected again", async () => {
      state.answer = "ready"
      await refreshUsage().click()
      await expect(noAccess).toHaveCount(0)
      await backToProviders()
      await expect(connectedRow()).toBeVisible()
    })
  } finally {
    setDefaultModel("local:stub")
  }
}
