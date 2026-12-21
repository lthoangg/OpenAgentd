// The hosted model on the first-run card: signed out it offers the existing
// sign-in; signed in it asks the serving endpoint, and only a catalog with a
// model gets the offer, with where the prompts go, before Use hosted model; a
// service that does not answer says it could not check and offers Retry; an
// account without access sees nothing; every other way in stays.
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
import { ME, cloudStandIn, connected, openAccountDevices } from "../cloud-stand-in.mjs"

export default async function hostedModel(ctx) {
  const { page, expect, step, newSessionInDemo, setDefaultModel, phone, open, send, run } = ctx
  // The account is the Cloud stand-in's: a hosted model scope exists only while it is connected.
  const cloud = await cloudStandIn(page)
  const account = { A: "AAAA 0001", B: "BBBB 0002" }
  const used = { [account.A]: 20, [account.B]: 60 }
  const scopeNow = () => (cloud.status.state === "connected" ? cloud.status.fingerprint : null)
  const fixture = { id: "agentd", label: "Hosted fixture", description: "", kind: "account", credentials: [], saved_credentials: {}, env_var: "", env_vars: [], oauth_command: "", docs_url: "", is_saved: false, cached_models: [], visible_models: [], is_disconnected: false, public_access: false, stored_credentials: [], env_pinned: false }
  const state = { answer: "ready", accepted: false, calls: [], usageCalls: [] }
  await page.route(/\/api\/settings\/providers(\/agentd\/(models|hosted-notice))?$/, async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^.*\/api/, "")
    state.calls.push(`${request.method()} ${path}`)
    if (path.endsWith("/models")) {
      const models = state.answer === "ready" ? ["any-id-the-endpoint-uses"] : []
      return route.fulfill({ json: { provider: fixture.id, models, source: "provider", state: state.answer } })
    }
    if (path.endsWith("/hosted-notice")) {
      state.accepted = true
      return route.fulfill({ json: { provider: fixture.id, accepted: true } })
    }
    const real = await (await route.fetch()).json()
    const scope = scopeNow()
    // Like the server: models are kept for the account only after it chose the
    // hosted model and its endpoint listed some.
    const listed = scope !== null && state.accepted && state.answer === "ready"
    const entry = { ...fixture, is_configured: scope !== null, hosted_account: scope, hosted_notice_accepted: state.accepted, cached_models: listed ? ["any-id-the-endpoint-uses"] : [] }
    return route.fulfill({ json: { ...real, providers: [...real.providers, entry] } })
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

    await step("signed out, the card offers Sign in to check access, and every other way in is still there", async () => {
      setDefaultModel(null)
      await newSessionInDemo()
      await expect(option.getByRole("heading", { name: "Hosted model" })).toBeVisible()
      await expect(option.getByText("Needs an OpenAgentd account with access to the beta.")).toBeVisible()
      await expect(page.getByRole("button", { name: "Anthropic", exact: true })).toBeVisible()
      expect(state.calls.some((c) => c.endsWith("/models"))).toBe(false)
    })

    await step("Sign in to check access opens the account sign-in", async () => {
      await option.getByRole("button", { name: "Sign in to check access" }).click()
      await expect(page.getByRole("dialog", { name: "Settings" }).getByRole("heading", { level: 1, name: "Account devices" })).toBeVisible()
      await page.keyboard.press("Escape")
    })

    await step("signed in with a service that does not answer: it could not check, with Retry, not a denial", async () => {
      cloud.status = connected({ fingerprint: account.A })
      state.answer = "unreachable"
      await newSessionInDemo()
      await expect(option.getByText("Can't check access to the hosted model right now.")).toBeVisible()
      await expect(option.getByRole("button", { name: "Retry" })).toBeVisible()
      await expect(option.getByText(/access to the beta/)).toHaveCount(0)
    })

    await step("signed in without access: nothing about the hosted model is shown", async () => {
      state.answer = "unavailable"
      await option.getByRole("button", { name: "Retry" }).click()
      await expect(option).toHaveCount(0)
      await expect(page.getByRole("button", { name: "Anthropic", exact: true })).toBeVisible()
    })

    await step("signed in with a model: the offer says where prompts go, before Use hosted model", async () => {
      state.answer = "ready"
      await newSessionInDemo()
      await expect(option.getByText("No API key needed. It runs online and receives your prompts, and any files or tool output in a request.")).toBeVisible()
      await expect(option.getByRole("button", { name: "Use hosted model" })).toBeVisible()
      await expect(option.getByText("any-id-the-endpoint-uses")).toHaveCount(0)
      expect(state.calls.some((c) => c.endsWith("/hosted-notice"))).toBe(false)
    })

    await step("Use hosted model records the notice first, then makes it the default model", async () => {
      await option.getByRole("button", { name: "Use hosted model" }).click()
      await expect.poll(() => state.calls.filter((c) => /hosted-notice|default-model/.test(c))).toEqual(["PUT /settings/providers/agentd/hosted-notice", "POST /settings/default-model"])
    })

    // Settings → Model providers, the way a person opens it at either width.
    const dialog = page.getByRole("dialog", { name: "Settings" })
    const pageRow = (name) => dialog.getByRole("button", { name: new RegExp(`^${name}(?![\\w])`) }).first()
    const toList = async () => { if (phone) await dialog.getByRole("button", { name: "Back to Settings" }).click() }
    const openProviders = async () => {
      await pageRow("Model providers").click()
      await expect(dialog.getByRole("heading", { level: 1, name: "Model providers" })).toBeVisible()
    }
    // Connected, the card is listed; signed out it is one of the providers to add.
    // Each waits for the list to say so: a list read again after an account
    // change shows the last one's for a moment, and a click there is lost.
    const openCard = async (signedIn) => {
      if (signedIn) {
        await dialog.getByRole("region", { name: /^Connected/ }).getByRole("button", { name: /Hosted fixture/ }).click()
        return
      }
      const filter = dialog.getByRole("searchbox", { name: /^Filter/ })
      await filter.fill("Hosted fixture")
      await dialog.getByRole("region", { name: /^Add a provider/ }).getByRole("button", { name: /Hosted fixture/ }).click()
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
      expect(state.usageCalls).toEqual([account.A, account.B])
    })

    const connectedRow = () => dialog.getByRole("region", { name: /^Connected/ }).getByRole("button", { name: /Hosted fixture/ })
    await step("access ends: Refresh says so at once, and the card leaves Connected", async () => {
      state.answer = "unavailable"
      await refreshUsage().click()
      await expect(connectedRow()).toHaveCount(0)
      await openCard(false)
      await expect(dialog.getByText("This account doesn't have access to the hosted model.")).toBeVisible()
    })

    await step("access given again: Refresh finds it without reopening, and the card is Connected again", async () => {
      state.answer = "ready"
      await refreshUsage().click()
      await expect(connectedRow()).toBeVisible()
      await expect(dialog.getByText("This account doesn't have access to the hosted model.")).toHaveCount(0)
    })
  } finally {
    setDefaultModel("local:stub")
  }
}
