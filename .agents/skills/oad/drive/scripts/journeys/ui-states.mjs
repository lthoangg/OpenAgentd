// What a screen says when something fails or is still loading, and the
// shared confirm and action sheet (DESIGN.md → Rulebook 7, and DESIGN.md → Rulebook 10): a folder
// list that failed, a workspace whose sessions could not be read, the flat
// session list when it failed (Automations' error is in automations.mjs), the
// TypeScript tools line, a title loading in Usage and in a Read row, deleting a workspace
// group, the QR scanner's focus, and ✎'s sheet on a phone.
// Feature notes: ../../features/ui-states.md
export default async function uiStates({ page, expect, step, open, phone, run, demo, seedSession, newSessionInDemo, send, hold }) {
  /** Chats on a phone, which reopens the last chat at `/`. */
  const home = async () => {
    await open("/")
    if (!phone) return
    const back = page.getByRole("button", { name: "Back to Sessions" })
    const chats = page.locator("[data-sessions-page-header] h1")
    await back.or(chats).first().waitFor()
    if (await back.isVisible()) await back.click()
  }
  /** Wait for the page's finite animations (a toast or a sheet coming in), so the photo shows it settled. A cancelled one counts as done. */
  // Resolves to nothing: a finished Animation cannot be serialized back to the journey.
  const settled = () => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}))).then(() => {}))
  const down = (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "The server is busy." }) })

  await step("a folder list that fails to load says so, with Retry", async () => {
    // The picker needs a folder to start in: open demo first.
    await newSessionInDemo()
    await page.route("**/agent/workspace/tree", down)
    // A reload of the draft, as after the app was away: nothing cached to fall back on.
    await page.reload({ waitUntil: "load" })
    // A phone reopens on Sessions, whose list is where its folders are; a
    // desktop stays on the draft, whose folder chip has the picker.
    const where = phone ? page.getByRole("complementary").first() : page.getByRole("main")
    const says = phone ? "Couldn't load workspaces." : "Couldn't load folders."
    // The app retries a failed read a few times (about 7 s) before it says so.
    await expect(where.getByText(says)).toBeVisible({ timeout: 20_000 })
    // A read after the failure (a remount, an invalidation) keeps the error
    // and shows Retry busy; wait it out, so the next step presses Retry
    // itself rather than racing that read.
    await expect(where.getByRole("button", { name: "Retry", exact: true })).toBeEnabled({ timeout: 20_000 })
    await expect(where.getByText(says)).toBeVisible()
  })

  await step("Retry loads them", async () => {
    await page.unroute("**/agent/workspace/tree")
    const where = phone ? page.getByRole("complementary").first() : page.getByRole("main")
    await where.getByRole("button", { name: "Retry", exact: true }).click()
    await expect(page.getByText(/Couldn't load (folders|workspaces)\./)).toHaveCount(0)
  })

  await step("a workspace whose sessions cannot be read says so, not a blank draft", async () => {
    await page.route(/\/agent\/sessions\?/, down)
    await open("/")
    const list = page.getByRole("complementary").first()
    if (phone) {
      // A phone's Chats has no workspace row that opens its last chat: the
      // group's own list says it could not load (WorkspaceSessionList).
      await expect(list.getByText("Couldn't load sessions.").first()).toBeVisible({ timeout: 20_000 })
      await page.unroute(/\/agent\/sessions\?/)
      return
    }
    await list.getByRole("button", { name: "Open workspace demo", exact: true }).click()
    const toast = page.getByText("Couldn't open the last session")
    await expect(toast).toBeInViewport({ timeout: 20_000 })
    await settled()
    await page.unroute(/\/agent\/sessions\?/)
  })

  /** Switch the session list's view with the header's switch: "Workspace" or "Status". */
  const groupSessionsBy = async (label) => {
    const choice = page.getByRole("radiogroup", { name: "Group sessions by" }).first().getByRole("radio", { name: label, exact: true })
    await choice.click()
    await expect(choice).toHaveAttribute("aria-checked", "true")
  }

  const listed = `Listed ${run}`
  await step("sessions in one list that cannot be read say so, not \"No sessions yet\"", async () => {
    await seedSession(listed)
    await home()
    await groupSessionsBy("Status")
    await page.route(/\/agent\/sessions\?/, down)
    // Opened again, as after the app was away: nothing cached to fall back on.
    await home()
    const list = page.getByRole("complementary").first()
    await expect(list.getByText("Couldn't load sessions.")).toBeVisible({ timeout: 20_000 })
    await expect(list.getByRole("button", { name: "Retry", exact: true })).toBeVisible()
    await expect(list.getByText("No sessions yet")).toHaveCount(0)
  })

  await step("Retry lists them", async () => {
    await page.unroute(/\/agent\/sessions\?/)
    const list = page.getByRole("complementary").first()
    await list.getByRole("button", { name: "Retry", exact: true }).click()
    await expect(list.getByText(listed).first()).toBeVisible()
    await expect(list.getByText("Couldn't load sessions.")).toHaveCount(0)
    await groupSessionsBy("Workspace")
  })

  await step("a folder missing TypeScript tools gets one status line, not a dialog", async () => {
    // The server says so on the app's event feed when an edit needs the
    // tools; this one is answered with that event, then left to the server.
    let served = false
    await page.route("**/events/stream*", async (route) => {
      if (served) return route.continue()
      served = true
      const data = JSON.stringify({ component: "typescript", workspace: demo, downloads_enabled: true, language_server_version: "4.3.3", typescript_version: "5.8.2" })
      await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" }, body: `event: lsp_install_required\ndata: ${data}\n\n` })
    })
    await home()
    const line = page.getByRole("status", { name: "Install TypeScript language tools" })
    await expect(line).toBeVisible()
    await expect(line.getByText("Install TypeScript tools for demo?")).toBeVisible()
    await expect(line.getByRole("button", { name: "Install tools", exact: true })).toBeVisible()
    await expect(page.getByRole("dialog", { name: /TypeScript/ })).toHaveCount(0)
    await page.unroute("**/events/stream*")
    await settled()
  })

  await step("Later closes it", async () => {
    await page.getByRole("status", { name: "Install TypeScript language tools" }).getByRole("button", { name: "Later", exact: true }).click()
    await expect(page.getByRole("status", { name: "Install TypeScript language tools" })).toHaveCount(0)
  })

  await step("a session's title loading in Usage shows a skeleton, not a word", async () => {
    const id = await seedSession(`Usage of ${run}`)
    // Hold the summary that names the session, so the loading state stays long enough to see.
    await page.route("**/observability/summary*", async (route) => {
      await new Promise((r) => setTimeout(r, 6000))
      await route.continue().catch(() => {})
    })
    await open(`/telemetry?session=${id}`)
    // A phone folds the filters, the session's among them, under one button
    // (a sheet), and so does Usage in a canvas narrower than 640px (a popover).
    // Usage is the overlay there (no canvas in the Sessions stack), a canvas tab on a desktop chat.
    if (phone) await page.getByRole("dialog", { name: "Usage" }).getByRole("button", { name: /^Filters/ }).click()
    else {
      const filters = page.getByRole("button", { name: /^Filters/ })
      await filters.or(page.getByRole("status", { name: "Loading the session's title" })).first().waitFor()
      if (await filters.isVisible()) await filters.click()
    }
    await expect(page.getByRole("status", { name: "Loading the session's title" })).toBeVisible()
    await expect(page.getByText("Loading…")).toHaveCount(0)
    // Nothing is known about the server yet, so it is not told to update.
    await expect(page.getByText("Update the server to filter by project or model.")).toHaveCount(0)
  })

  await step("then the session's name", async () => {
    await expect(page.getByRole("status", { name: "Loading the session's title" })).toHaveCount(0, { timeout: 10_000 })
    await page.unroute("**/observability/summary*")
  })

  await step("closed, Usage stays closed when the app opens again", async () => {
    // Escape closes what is on top: on a phone the Filters sheet, then Done closes Usage.
    // On a desktop chat it is a canvas tab, closed with its ×.
    const tab = page.getByRole("button", { name: "Close Usage", exact: true })
    // A desktop canvas's Filters popover closes first.
    if (!phone && await page.getByRole("dialog", { name: "Usage filters" }).isVisible()) await page.keyboard.press("Escape")
    if (await tab.isVisible()) await tab.click()
    else await page.keyboard.press("Escape")
    if (phone) await page.getByRole("dialog", { name: "Usage" }).getByRole("button", { name: "Done", exact: true }).click()
    await expect(page.getByRole("dialog", { name: "Usage" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Close Usage", exact: true })).toHaveCount(0)
    await home()
    // The link that opened it is not saved as the place to come back to.
    const saved = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("oa-last-route")).map((k) => localStorage.getItem(k)))
    expect(saved.some((route) => route?.startsWith("/telemetry"))).toBe(false)
    await expect(page.getByRole("dialog", { name: "Usage" })).toHaveCount(0)
  })

  await step("a Read row's line count loading shows a skeleton, not a word", async () => {
    const id = await seedSession(`Read for ${run}\ndrive:read {"path": "README.md"}`)
    // Hold the result the row fetches once opened, so the loading state stays to be seen.
    await page.route("**/tool-results/**", async (route) => {
      await new Promise((r) => setTimeout(r, 6000))
      await route.continue().catch(() => {})
    })
    await open(`/${id}`)
    // The turn's tool calls may be folded into one line, "1 read", first.
    const folded = page.getByRole("button", { name: "1 read", exact: true })
    const row = page.getByRole("button", { name: "Expand read details", exact: true })
    await folded.or(row).first().waitFor()
    if (await folded.isVisible()) await folded.click()
    await row.click()
    await expect(page.getByRole("status", { name: "Loading lines" })).toBeVisible()
    await expect(page.getByText("Loading…")).toHaveCount(0)
  })

  await step("then the lines it read", async () => {
    // A whole-file read has no range to count, so the lines themselves show.
    await expect(page.getByText("A repository the drive journeys change.")).toBeVisible({ timeout: 10_000 })
    await expect(page.getByRole("status", { name: "Loading lines" })).toHaveCount(0)
    await page.unroute("**/tool-results/**")
  })

  /** Answer a held request after `ms`, so its loading state stays on screen long enough to see. */
  const late = (ms) => async (route) => {
    await new Promise((r) => setTimeout(r, ms))
    await route.continue().catch(() => {})
  }

  await step("opening a session shows the conversation's outline, not a spinner", async () => {
    const prompt = `Outline for ${run}`
    const id = await seedSession(prompt)
    // Hold everything about this session (its row and its history): the screen has nothing of it yet.
    const about = new RegExp(`/agent/(sessions/)?${id}`)
    await page.route(about, late(6000))
    await open(`/${id}`)
    await expect(page.getByRole("status", { name: /^(Opening session…|Loading conversation)$/ }).first()).toBeVisible()
    // Placeholders wait a beat before they fade in: let them, so the photo shows them.
    await settled()
    // Named for screen readers only: no sentence, no spinner word.
    await expect(page.getByText("Opening session…", { exact: true })).toHaveCount(0)
    await expect(page.getByText("Loading…", { exact: true })).toHaveCount(0)
    // Nor a wrong title: the title's place is held too.
    await expect(page.getByText("Choose a workspace", { exact: true })).toHaveCount(0)
    await expect(page.getByText("Untitled session", { exact: true })).toHaveCount(0)
  })

  await step("then the conversation lands where the outline was", async () => {
    // In the transcript: a phone's Chats, under the pushed chat, lists the row by that name too.
    await expect(page.getByLabel("Transcript").getByText(`Outline for ${run}`).first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole("status", { name: /^(Opening session…|Loading conversation)$/ })).toHaveCount(0)
    // Released only now: unroute waits for the held requests, and the photo
    // of the step before must show the screen while they are held.
    await page.unrouteAll({ behavior: "ignoreErrors" })
  })

  await step("the session list's first load shows workspace-shaped rows", async () => {
    await page.route("**/agent/workspace/tree", late(6000))
    await home()
    const tree = page.getByRole("status", { name: "Loading workspaces" })
    await expect(tree).toBeVisible()
    await settled()
    await expect(page.getByText("No workspaces yet")).toHaveCount(0)
  })

  await step("then the workspaces", async () => {
    await expect(page.getByRole("button", { name: phone ? "Actions for demo" : "Open workspace demo", exact: true })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole("status", { name: "Loading workspaces" })).toHaveCount(0)
    await page.unroute("**/agent/workspace/tree")
  })

  await step("a file on its way shows its lines, not a spinner", async () => {
    // A session whose prompt cites the file; the reference opens it.
    const id = await seedSession(`Look at \`README.md:1\` ${run}`)
    await open(`/${id}`)
    await page.route("**/agent/workspace/files/read*", late(6000))
    await page.getByRole("button", { name: "README.md:1", exact: true }).first().click()
    await expect(page.getByRole("status", { name: "Loading file" })).toBeVisible()
    await settled()
    await expect(page.getByText("Loading…", { exact: true })).toHaveCount(0)
  })

  await step("then the file", async () => {
    await expect(page.getByText("A repository the drive journeys change.").first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole("status", { name: "Loading file" })).toHaveCount(0)
    await page.unroute("**/agent/workspace/files/read*")
  })

  const group = `Group ${run}`
  await step("deleting a workspace group asks first, with Cancel", async () => {
    await home()
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "Settings" })
    // Workspaces is its own row, under the Agent heading.
    await dialog.getByRole("button", { name: /^Workspaces\b/ }).first().click()
    await dialog.getByRole("button", { name: "New group" }).click()
    await dialog.getByRole("textbox", { name: "Group name" }).fill(group)
    await dialog.getByRole("button", { name: "Create group" }).click()
    await dialog.getByRole("button", { name: `Delete group ${group}` }).click()
    const confirm = page.getByRole("alertdialog", { name: `Delete ${group}?` }).or(page.getByRole("dialog", { name: `Delete ${group}?` }))
    await expect(confirm.getByRole("button", { name: "Cancel", exact: true })).toBeVisible()
    await expect(confirm.getByRole("button", { name: "Delete group", exact: true })).toBeVisible()
  })

  await step("Cancel keeps the group", async () => {
    await page.getByRole("button", { name: "Cancel", exact: true }).click()
    // On its way out the dialog still names the group, not "Delete group?".
    // Read once, at once: a retried check would pass as soon as it is gone.
    expect(await page.getByText("Delete group?", { exact: true }).count()).toBe(0)
    await expect(page.getByRole("dialog", { name: "Settings" }).getByText(group, { exact: true })).toBeVisible()
  })

  // The scanner needs the phone's camera, which a browser does not have:
  // the journey mounts the app's own viewfinder (QrScanOverlay, served by
  // the dev server with the app's React) beside an opener, in place of the
  // camera call, and checks it the way a keyboard user meets it.
  await step("the QR scanner takes focus on Cancel", async () => {
    const mount = () => page.evaluate(async () => {
      // The React the page itself loaded (a guessed ?v= breaks once Vite
      // re-optimizes its deps), so the overlay's hooks share its instance.
      const loaded = (name) => {
        const url = performance.getEntriesByType("resource").map((e) => e.name).find((u) => u.includes(`/node_modules/.vite/deps/${name}?v=`))
        if (!url) throw new Error(`the page loaded no ${name}`)
        return new URL(url).pathname + new URL(url).search
      }
      const reactModule = await import(loaded("react.js"))
      const React = reactModule.default ?? reactModule
      const client = await import(loaded("react-dom_client.js"))
      const createRoot = client.createRoot ?? client.default.createRoot
      const { QrScanOverlay } = await import("/src/components/phone/QrScanOverlay.tsx")
      const h = React.createElement
      function Harness() {
        const [open, setOpen] = React.useState(false)
        return h("div", { style: { position: "fixed", left: 16, bottom: 96, zIndex: 70 } },
          h("button", { type: "button", onClick: () => setOpen(true) }, "Open the scanner"),
          open && h(QrScanOverlay, { onCancel: () => setOpen(false) }))
      }
      const host = document.createElement("div")
      document.body.append(host)
      createRoot(host).render(h(Harness))
    })
    await home()
    // A dev server that found new deps during the run re-optimizes them, and
    // every URL the page holds turns stale (504): load the page again once.
    await mount().catch(async (error) => {
      if (!/dynamically imported module/.test(String(error))) throw error
      await page.reload()
      await home()
      await mount()
    })
    await page.getByRole("button", { name: "Open the scanner" }).click()
    const scanner = page.getByRole("dialog", { name: "Scan QR code" })
    await expect(scanner).toBeVisible()
    await expect(scanner.getByRole("button", { name: "Cancel", exact: true })).toBeFocused()
    await settled()
  })

  await step("Escape cancels it and focus goes back to the opener", async () => {
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog", { name: "Scan QR code" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Open the scanner" })).toBeFocused()
  })

  await step("a link to a session that is gone says Session not found, with a way back", async () => {
    // A well-formed id no session has, unique to this run.
    const hex = Buffer.from(run).toString("hex").padEnd(12, "0").slice(0, 12)
    await open(`/00000000-0000-7000-8000-${hex}`)
    await expect(page.getByRole("heading", { name: "Session not found" })).toBeVisible()
    await expect(page.getByRole("main").getByRole("button", { name: phone ? "Back to Sessions" : "New session", exact: true })).toBeVisible()
  })

  await step("its own button, under the words, takes the user back", async () => {
    const way = page.getByRole("main").getByRole("button", { name: phone ? "Back to Sessions" : "New session", exact: true })
    await way.click()
    await expect(page.getByRole("heading", { name: "Session not found" })).toHaveCount(0)
  })

  if (phone) {
    await step("holding ✎ opens a sheet of folders, with no Cancel row", async () => {
      await home()
      await hold(page.getByRole("button", { name: "New session", exact: true }))
      const sheet = page.getByRole("dialog", { name: "New session in…" })
      await expect(sheet.getByRole("button", { name: /demo/ }).first()).toBeVisible()
      // Action sheets close by a tap outside or a pull down (design/phone.md).
      await expect(sheet.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0)
      await settled()
      // The release's click must not have closed it.
      await expect(sheet).toBeVisible()
    })

    await step("a tap outside closes it", async () => {
      await page.mouse.click(200, 80)
      await expect(page.getByRole("dialog", { name: "New session in…" })).toHaveCount(0)
    })
  }

  await step("a stopped turn ends on Stopped · Resume; on a phone the Stopped toast sits just above the composer", async () => {
    const id = await seedSession(`Stop base ${run}`)
    await open(`/${id}`)
    await send(`Stop me ${run} drive:shell ${JSON.stringify({ command: "sleep 30" })}`)
    const stop = page.getByRole("button", { name: "Stop generation" })
    await expect(stop).toBeVisible()
    // Stop once the shell runs on the server: a Stop before the turn starts there has nothing to stop.
    await expect(page.getByLabel("Transcript").locator("[data-tool-running]")).toBeVisible({ timeout: 10000 })
    await stop.click()
    const mark = page.getByLabel("Transcript").getByRole("note", { name: "Stopped" })
    await expect(mark).toBeVisible()
    await expect(mark.getByRole("button", { name: "Resume" })).toBeVisible()
    if (phone) {
      const toast = page.locator("[data-floating-notices]").getByRole("status").filter({ hasText: "Stopped" })
      await expect(toast).toBeVisible()
      await settled()
      const box = await toast.boundingBox()
      const dock = await page.locator("[data-composer-dock]").filter({ visible: true }).first().boundingBox()
      // Near the thumb: in the lower part of the screen, ending above the composer.
      expect(box.y).toBeGreaterThan(page.viewportSize().height / 2)
      expect(box.y + box.height).toBeLessThanOrEqual(dock.y + 1)
    }
  })

  await step("Resume sends Continue, and the mark stays on the stopped turn without its Resume", async () => {
    await page.getByLabel("Transcript").getByRole("note", { name: "Stopped" }).getByRole("button", { name: "Resume" }).click()
    await expect(page.getByLabel("Transcript").getByText(/Stub reply \(\w+\): Continue/)).toBeVisible()
    const mark = page.getByLabel("Transcript").getByRole("note", { name: "Stopped" })
    await expect(mark).toBeVisible()
    await expect(mark.getByRole("button", { name: "Resume" })).toHaveCount(0)
  })
}

