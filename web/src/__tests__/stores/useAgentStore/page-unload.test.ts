/**
 * The page leaving, as the session store sees it (``stores/page-life-state.ts``):
 * a leave prompt the person answers with Stay keeps the live feed; the page
 * actually going stops it; a page the back/forward cache restores is live.
 *
 * Mocks the API client through ./async-fixture; see there for why.
 */
import { describe, it, expect, beforeEach } from "bun:test"
import { resetAsyncStore } from "./async-fixture"
import { useAgentStore } from "@/stores/useAgentStore"
import { RELOAD_GRACE_MS, markPageReloading, pageUnloading, resetPageUnloading } from "@/stores/page-life"
import { useFakeTimers } from "../../fake-timers"

beforeEach(() => {
  resetAsyncStore()
  resetPageUnloading()
})

function openFeed(): AbortController {
  const controller = new AbortController()
  useAgentStore.setState({ sessionId: "s1", _abortController: controller })
  return controller
}

describe("the page leaving", () => {
  it("keeps the live feed when the person stays after the leave prompt", () => {
    const feed = openFeed()
    // An unsaved settings page cancels it; the person chose Stay.
    window.dispatchEvent(new Event("beforeunload", { cancelable: true }))

    expect(feed.signal.aborted).toBe(false)
    expect(pageUnloading()).toBe(false)
  })

  it("stops the feed when the page goes", () => {
    const feed = openFeed()
    window.dispatchEvent(new Event("pagehide"))

    expect(feed.signal.aborted).toBe(true)
    expect(pageUnloading()).toBe(true)
  })

  it("is live again when the back/forward cache restores the page", () => {
    openFeed()
    window.dispatchEvent(new Event("pagehide"))
    const shown = new Event("pageshow") as Event & { persisted: boolean }
    Object.defineProperty(shown, "persisted", { value: true })
    window.dispatchEvent(shown)

    expect(pageUnloading()).toBe(false)
  })
})

describe("the app reloading itself", () => {
  it("is leaving at once, and live again when no pagehide follows (Stay)", () => {
    const timers = useFakeTimers()
    try {
      markPageReloading()
      expect(pageUnloading()).toBe(true)
      timers.tick(RELOAD_GRACE_MS - 1)
      expect(pageUnloading()).toBe(true)
      timers.tick(1)
      expect(pageUnloading()).toBe(false)
    } finally {
      timers.restore()
    }
  })

  it("stays leaving once the page goes", () => {
    const timers = useFakeTimers()
    try {
      markPageReloading()
      window.dispatchEvent(new Event("pagehide"))
      timers.tick(RELOAD_GRACE_MS * 2)
      expect(pageUnloading()).toBe(true)
    } finally {
      timers.restore()
    }
  })
})
