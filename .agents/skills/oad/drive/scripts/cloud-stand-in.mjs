// A scripted stand-in for the OpenAgentd account cloud, for the Devices
// journeys (Settings → Account devices). The drive backend has no account (its environment is cleared
// and it reaches no cloud), so the page's `/api/cloud/*` calls are answered
// here, the way `stub_model.py` answers for the model. Everything else
// (the Settings dialog, the Account devices page, the server's health and its list
// of computers) is the real app.
//
// `cloud.status` is what GET /status answers; a journey moves it on to play
// the part of the account page or another device ("the account page saw the
// code"). `cloud.on["POST /login"] = (body) => nextStatus` scripts an answer;
// `cloud.calls` records every call with its body, for side-effect checks.

/** Synthetic: not a real device, code or secret. */
export const SIGNING_IN = {
  state: "signing_in",
  user_code: "WDJB-MJHT",
  url: "https://account.openagentd.dev/device",
  fingerprint: "7F3A 21C9",
  expires_in: 600,
  add_link: "agentd://add?c=WDJBMJHT&d=drive-device-0000&k=drive-only",
}

export const ME = { device_id: "me", fingerprint: "7F3A 21C9", signer: true, server: true, client: true, me: true, kind: "macos", name: null, online: true }
export const PHONE = { device_id: "phone", fingerprint: "9C02 E1B7", signer: false, server: false, client: true, me: false, kind: "ios", name: "Drive iPhone", online: null }

export const connected = (extra = {}) => ({ state: "connected", fingerprint: ME.fingerprint, signer: true, server: true, client: true, relay: { state: "online" }, sessions: 0, ...extra })

export async function cloudStandIn(page, initial = { state: "guest", notice: null }) {
  const cloud = { status: initial, devices: [ME], pending: [], on: {}, calls: [] }
  await page.route(/\/api\/cloud\//, async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^.*\/api\/cloud/, "")
    const key = `${request.method()} ${path}`
    let body = null
    try { body = request.postDataJSON() } catch { body = null }
    cloud.calls.push({ key, body })
    if (cloud.on[key]) {
      const answer = cloud.on[key](body)
      if (answer && answer.state) cloud.status = answer
      return route.fulfill({ json: answer ?? cloud.status })
    }
    if (key === "GET /status") return route.fulfill({ json: cloud.status })
    if (key === "GET /devices") return route.fulfill({ json: cloud.devices })
    if (key === "GET /pending") return route.fulfill({ json: cloud.pending })
    if (key === "GET /direct/setting") return route.fulfill({ json: { on: false, port: null } })
    return route.fulfill({ status: 404, json: { detail: `the stand-in has no ${key}` } })
  })
  return cloud
}

/** Settings → Remote control → Account devices, the way a person opens it at either width. */
export async function openAccountDevices({ page, expect, open }) {
  await open("/")
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Settings" })
  await dialog.getByRole("button", { name: /^Account devices(?![\w])/ }).first().click()
  await expect(dialog.getByRole("heading", { level: 1, name: "Account devices" })).toBeVisible()
  return dialog
}
