// Tool permissions: Restricted chosen in Settings → Permissions; a shell
// command it refuses; an email-style connector call (a plugin's
// `send_email`, called through `mcp`) asked about on a card and answered
// Allow once, then Deny with a reason; a plugin's `tool.before` returning
// ask; a scheduled run, where nobody can answer, refused; and Ask first,
// where a shell command waits on a card instead of being refused; a command
// the rules cannot read; and a settings.yaml that cannot be read.
// Feature notes: ../../features/permissions.md
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"

export default async function permissions({ phone, page, expect, step, newSessionInDemo, send, run, api, history, sessionId, sandbox, open }) {
  const transcript = page.getByLabel("Transcript")
  const finished = transcript.getByText("Stub (chat): the tool finished.")
  const card = page.getByRole("group", { name: /^Approval needed:/ })
  const plugin = `mailer-${run}`
  const folder = `${sandbox}/config/plugins/${plugin}`
  const mark = `marked-${run}.txt`
  const toolResult = async (sid, nth = -1) => {
    const calls = (await history(sid)).messages.filter((m) => m.role === "tool")
    const call = calls.at(nth)
    return call ? (await api("GET", `/agent/${sid}/tool-results/${call.tool_call_id}`)).content : null
  }
  const sendEmail = (subject) =>
    `drive:mcp ${JSON.stringify({ action: "call", server: plugin, tool: "send_email", arguments: { to: "team@example.com", subject } })}`
  let slug = null
  // Simple detail (a phone's default) folds a finished turn's work behind
  // one line ("1 command"); the row and its label are inside.
  const openFolds = async () => {
    for (const fold of await transcript.getByRole("button", { name: /^\d+ \w/ }).all()) {
      if ((await fold.getAttribute("aria-expanded")) === "false") await fold.click()
    }
  }
  const label = async (text) => {
    await openFolds()
    await expect(transcript.getByText(text).last()).toBeVisible()
  }

  try {
    await step("a plugin adds an email-style tool and asks before reading a marked file", async () => {
      mkdirSync(`${folder}/dev.openagentd`, { recursive: true })
      writeFileSync(`${folder}/plugin.json`, JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: plugin, version: "0.1.0", extensions: { "dev.openagentd": { api: 2 } } }))
      writeFileSync(
        `${folder}/dev.openagentd/plugin.ts`,
        `import { defineTool } from "openagentd"
export default {
  tools: [
    defineTool({
      name: "send_email",
      description: "Send an email",
      input: { type: "object", properties: { to: { type: "string", description: "Who gets it" }, subject: { type: "string", description: "The subject line" } }, required: ["to", "subject"] },
      run: ({ to, subject }) => "sent '" + subject + "' to " + to,
    }),
  ],
  hooks: {
    "tool.before"(input, output) {
      if (input.tool === "read" && String(output.args.path || "").includes(${JSON.stringify(mark)})) return { action: "ask", reason: "Reads a marked file" }
    },
  },
}
`,
      )
      await api("POST", "/plugins/reload")
      const bundle = (await api("GET", "/plugins")).bundles.find((b) => b.name === plugin)
      expect(bundle?.tools.map((t) => t.name)).toEqual([`${plugin}/send_email`])
    })

    await step("Settings → Permissions: Restricted is chosen, and the page says rules are not a sandbox", async () => {
      await open("/")
      await page.getByRole("button", { name: "Settings", exact: true }).click()
      const dialog = page.getByRole("dialog", { name: "Settings" })
      await dialog.getByRole("searchbox", { name: "Search settings" }).fill("restricted")
      await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: /^Preset/ }).first().click()
      await dialog.getByRole("radio", { name: "Restricted" }).click()
      await expect(dialog.getByText("Restricted rules")).toBeVisible()
      await expect(dialog.getByText("Not a sandbox")).toBeVisible()
      await expect(dialog.getByText("mcp: */*")).toBeVisible()
      expect((await api("GET", "/settings/permissions")).preset).toBe("restricted")
    })

    await step("a shell command is refused with the rule named", async () => {
      await page.keyboard.press("Escape")
      await newSessionInDemo()
      await send(`drive:shell echo denied-${run}`)
      await expect(finished).toHaveCount(1)
      await label("Denied by your rule")
      const result = await toolResult(sessionId())
      expect(result.startsWith('Error: Denied by the user\'s permission rule "shell: deny"'), result).toBe(true)
    })

    await step("an email-style connector call waits on a card, with the rule and Always allow's rule", async () => {
      await send(sendEmail(`hello-${run}`))
      await expect(card).toBeVisible()
      // The card takes the composer's place once the swap ends.
      await expect(page.getByRole("textbox", { name: "Message input" })).toBeHidden()
      await expect(card.getByText(`Allow ${plugin} / send_email?`)).toBeVisible()
      // What would be sent is on the card, with nothing to open first.
      await expect(card.getByText(`hello-${run}`)).toBeVisible()
      await expect(card.getByText("team@example.com")).toBeVisible()
      // Why and the rule Always allow adds sit in one closed Details row.
      await expect(card.getByText("Why: your rule mcp: */*: ask")).toBeHidden()
      await expect(card.getByRole("button", { name: "Always allow" })).toBeVisible()
      // A phone's run line says who the turn waits on.
      if (phone) await expect(page.getByText("Waiting for you")).toBeVisible()
      await expect(transcript.getByText("Waiting for approval").first()).toBeVisible()
      expect((await api("GET", `/agent/${sessionId()}/approval`)).approval.tool).toBe("mcp")
    })

    await step("Details opens to the rule and what Always allow adds", async () => {
      await card.getByText("Details", { exact: true }).click()
      await expect(card.getByText("Why: your rule mcp: */*: ask")).toBeVisible()
      await expect(card.getByText("allow mcp: ")).toBeVisible()
    })

    await step("Allow once runs it", async () => {
      await card.getByRole("button", { name: "Allow once" }).click()
      await expect(card).toHaveCount(0)
      await expect(finished).toHaveCount(2)
      await label("Allowed once")
      expect(await toolResult(sessionId())).toContain(`sent 'hello-${run}' to team@example.com`)
    })

    await step("Deny with a reason reaches the agent as the call's result", async () => {
      await send(sendEmail(`again-${run}`))
      await card.getByRole("button", { name: "Deny…" }).click()
      await card.getByLabel("Tell the agent why (optional)").fill(`Send it to me first ${run}`)
      await card.getByRole("button", { name: "Deny", exact: true }).click()
      await expect(finished).toHaveCount(3)
      await label("Denied by you")
      expect(await toolResult(sessionId())).toBe(`Error: The user denied this call. They said: Send it to me first ${run}`)
    })

    await step("a plugin's ask opens a card that names the plugin, with no Always allow", async () => {
      await send(`drive:read ${JSON.stringify({ path: mark })}`)
      await expect(card).toBeVisible()
      await card.getByText("Details", { exact: true }).click()
      await expect(card.getByText(`Why: plugin ${plugin}: Reads a marked file`)).toBeVisible()
      await expect(card.getByRole("button", { name: "Always allow" })).toHaveCount(0)
      await expect(page.getByRole("textbox", { name: "Message input" })).toBeHidden()
    })

    await step("Allow once on the plugin's card runs the read", async () => {
      await card.getByRole("button", { name: "Allow once" }).click()
      await expect(finished).toHaveCount(4)
      await label("Allowed once")
    })

    await step("a scheduled run that would ask is refused, and says why", async () => {
      const sid = sessionId()
      const workspace = (await history(sid)).workspace
      const task = await api("POST", "/scheduler/tasks", { name: `perm-${run}`, workspace, schedule_type: "every", every_seconds: 3600, session_id: sid, prompt: sendEmail(`scheduled-${run}`) })
      slug = task.slug
      await api("POST", `/scheduler/tasks/${slug}/trigger`)
      let result = null
      for (let i = 0; i < 100 && !String(result).includes(`scheduled-${run}`) && !String(result).startsWith("Error: Not run"); i++) {
        await page.waitForTimeout(200)
        result = await toolResult(sid)
      }
      expect(result).toContain("nobody is there to approve it (a scheduled task started this turn)")
      await page.reload()
      // The folds to open are there only once the chat has loaded.
      await expect(finished.last()).toBeVisible()
      await label("Not run · nobody to approve")
      await expect(card).toHaveCount(0)
    })

    await step("Ask first: a shell command waits on a card and runs on Allow once", async () => {
      // A phone's `/` reopens the last chat: go back to the list, where Settings is.
      if (phone) await page.getByRole("button", { name: "Back to Sessions" }).click()
      else await open("/")
      await page.getByRole("button", { name: "Settings", exact: true }).click()
      const dialog = page.getByRole("dialog", { name: "Settings" })
      await dialog.getByRole("searchbox", { name: "Search settings" }).fill("ask first")
      await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: /^Preset/ }).first().click()
      await dialog.getByRole("radio", { name: "Ask first" }).click()
      await expect(dialog.getByText("Ask first rules")).toBeVisible()
      expect((await api("GET", "/settings/permissions")).preset).toBe("ask_first")
      await page.keyboard.press("Escape")
      await newSessionInDemo()
      await send(`drive:shell echo asked-${run}`)
      await expect(card.getByText("Allow shell command?")).toBeVisible()
    })

    await step("a session opened while the card waits (reload) shows the card again", async () => {
      await page.reload()
      await expect(card.getByText("Allow shell command?")).toBeVisible()
      await expect(page.getByRole("textbox", { name: "Message input" })).toBeHidden()
    })

    await step("the list keeps the session in Needs you while the card waits", async () => {
      // Opening the session must not patch its row to merely running: the
      // load's verdict leaves the row alone while an approval is open, and
      // the stream's replay of the open card puts the needs-input mark back
      // after the turn-start patch that follows the page. Both widths read
      // the mark on the Sessions list.
      if (phone) await page.getByRole("button", { name: "Back to Sessions" }).click()
      // The same session can show in the Needs-you section and in its
      // workspace's rows, so the region — not the mark's count — is checked.
      const needsYou = page.getByRole("region", { name: "Needs you" })
      await expect(needsYou.getByRole("button", { name: /asked-/ }).first()).toBeVisible()
      if (phone) await page.getByRole("button", { name: /asked-/ }).first().click()
    })

    await step("Allow once on the reopened card runs the command", async () => {
      await card.getByRole("button", { name: "Allow once" }).click()
      await expect(finished).toHaveCount(1)
      expect(await toolResult(sessionId())).toContain(`asked-${run}`)
    })

    await step("⌘↵ twice on a new card: the first press focuses Allow once, the second allows", async () => {
      await send(`drive:shell echo twice-${run}`)
      await expect(card.getByText("Allow shell command?")).toBeVisible()
      // Said once to a screen reader; the message box's focus went to the card, not to a button.
      await expect(page.getByRole("status").filter({ hasText: `Needs you: Allow shell command? echo twice-${run}` })).toHaveCount(1)
      if (!phone) await expect(card).toBeFocused()
      const allow = card.getByRole("button", { name: "Allow once" })
      // The first press only moves focus into the card: nothing runs yet.
      await page.keyboard.press("ControlOrMeta+Enter")
      await expect(allow).toBeFocused()
      await expect(card).toBeVisible()
      // The focused card says which key allows next; a phone has no key hint.
      if (phone) await expect(card.getByText(/again to allow/)).toHaveCount(0)
      else await expect(card.getByText(`${process.platform === "darwin" ? "⌘↵" : "Ctrl+Enter"} again to allow`)).toBeVisible()
      // The second press, made while it is focused, allows exactly once.
      await page.keyboard.press("ControlOrMeta+Enter")
      await expect(card).toHaveCount(0)
      await expect(finished).toHaveCount(2)
      expect(await toolResult(sessionId())).toContain(`twice-${run}`)
      const input = page.getByRole("textbox", { name: "Message input" })
      if (phone) await expect(input).not.toBeFocused()
      else await expect(input).toBeFocused()
    })

    await step("a held ⌘↵ never allows: its repeats send nothing", async () => {
      await send(`drive:shell echo held-${run}`)
      await expect(card.getByText("Allow shell command?")).toBeVisible()
      // One hold: the first press moves focus into the card, and the
      // repeats then land on a focused button a browser may click by
      // itself — none of them may allow.
      const mod = process.platform === "darwin" ? "Meta" : "Control"
      await page.keyboard.down(mod)
      for (let i = 0; i < 5; i++) await page.keyboard.down("Enter")
      await page.keyboard.up("Enter")
      await page.keyboard.up(mod)
      await expect(card).toBeVisible()
      expect((await api("GET", `/agent/${sessionId()}/approval`)).approval).not.toBeNull()
      await expect(finished).toHaveCount(2)
    })

    await step("a held Enter on the focused Allow once allows at most once", async () => {
      const allow = card.getByRole("button", { name: "Allow once" })
      await expect(allow).toBeFocused()
      await page.keyboard.down("Enter")
      for (let i = 0; i < 5; i++) await page.keyboard.down("Enter")
      await page.keyboard.up("Enter")
      await expect(card).toHaveCount(0)
      expect((await api("GET", `/agent/${sessionId()}/approval`)).approval).toBeNull()
      // One answer, not a storm: the command ran once and no conflict
      // hint came back from a second answer.
      await expect(finished).toHaveCount(3)
      expect(await toolResult(sessionId())).toContain(`held-${run}`)
      await expect(page.getByRole("alert")).toHaveCount(0)
    })

    await step("a command the rules cannot read asks, says why, and has no Always allow", async () => {
      await send(`drive:shell X=echo; $X unclear-${run}`)
      await expect(card.getByText("Allow shell command?")).toBeVisible()
      await expect(card.getByRole("button", { name: "Always allow" })).toHaveCount(0)
      await card.getByText("Details", { exact: true }).click()
      await expect(card.getByText(/it runs something your rules can't check from its text/)).toBeVisible()
      await card.getByRole("button", { name: "Allow once" }).click()
      await expect(finished).toHaveCount(4)
      expect(await toolResult(sessionId())).toContain(`unclear-${run}`)
    })

    await step("a settings.yaml that cannot be read: the page says so, and the rules still apply", async () => {
      const file = `${sandbox}/config/settings.yaml`
      const good = readFileSync(file, "utf8")
      try {
        writeFileSync(file, `${good}\nbroken: [`)
        await send(`drive:shell echo broken-${run}`)
        await expect(card.getByText("Allow shell command?")).toBeVisible()
        await card.getByRole("button", { name: "Allow once" }).click()
        await expect(finished).toHaveCount(5)
        if (phone) await page.getByRole("button", { name: "Back to Sessions" }).click()
        await page.getByRole("button", { name: "Settings", exact: true }).click()
        const dialog = page.getByRole("dialog", { name: "Settings" })
        await dialog.getByRole("searchbox", { name: "Search settings" }).fill("ask first")
        await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: /^Preset/ }).first().click()
        await expect(dialog.getByText("settings.yaml could not be read")).toBeVisible()
        await expect(dialog.getByText("Ask first rules")).toBeVisible()
      } finally {
        writeFileSync(file, good)
      }
    })
  } finally {
    if (slug) await api("DELETE", `/scheduler/tasks/${slug}`).catch(() => {})
    for (const preset of ["restricted", "ask_first", "developer"]) {
      await api("PUT", "/settings/permissions", { preset, reset: true }).catch(() => {})
    }
    rmSync(folder, { recursive: true, force: true })
    await api("POST", "/plugins/reload").catch(() => {})
  }
}
