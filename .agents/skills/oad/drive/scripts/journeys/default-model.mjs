// The default model is the `model:` line of the default agent's profile
// (config/agents/openagentd.md): Settings → Model providers has no picker for
// it, and an edit of the file is what new sessions use. Settings → Tools lists
// the built-in tools with nothing to turn on.
// Feature notes: ../../features/default-model.md
import { readFileSync } from "node:fs"

export default async function defaultModel({ page, expect, step, open, phone, api, sandbox, setDefaultModel }) {
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const profile = () => readFileSync(`${sandbox}/config/agents/openagentd.md`, "utf8")
  const openSection = async (name) => {
    await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await expect(dialog.getByRole("searchbox", { name: "Search settings" })).toBeVisible()
    await dialog.getByRole("button", { name, exact: true }).first().click()
    await expect(dialog.getByRole("heading", { name, level: 1 })).toBeVisible()
  }

  await step("the first model choice wrote the default agent's profile", async () => {
    expect(profile()).toContain("model: local:stub")
    expect(profile()).toContain("Work on the human's code")
    expect(await api("GET", "/agent/settings")).toEqual({ model: "local:stub", thinking_level: null })
  })

  await step("Model providers lists the providers, with no default model picker", async () => {
    await openSection("Model providers")
    await expect(dialog.getByRole("heading", { name: "Default model" })).toHaveCount(0)
    await expect(dialog.getByRole("radiogroup", { name: "Thinking level", exact: true })).toHaveCount(0)
  })

  try {
    await step("an edit of the file is the new default", async () => {
      setDefaultModel("anthropic:stub")
      await expect.poll(async () => (await api("GET", "/agent/settings")).model).toBe("anthropic:stub")
    })

    await step("Tools lists the built-in tools, with nothing to change", async () => {
      if (phone) await page.reload({ waitUntil: "load" })
      // Tools is its own row, under the Agent heading.
      await openSection("Tools")
      // On a phone the section list stays mounted under the page and is hidden
      // from assistive tech only once the push settles; read the page itself.
      const tools = dialog.getByRole("region", { name: "Tools", exact: true })
      for (const group of ["Files", "Commands and web", "Planning and teamwork", "Extensions"]) {
        await expect(tools.getByRole("heading", { name: group })).toBeVisible()
      }
      await expect(dialog.getByText("read", { exact: true })).toBeVisible()
      // The one switch is the code check that runs after an edit, not a tool's.
      await expect(tools.getByRole("switch")).toHaveCount(1)
      await expect(tools.getByRole("switch", { name: "Check code after edits" })).toBeVisible()
      await expect(dialog.getByRole("button", { name: "Save", exact: true })).toHaveCount(0)
    })

    await step("opening a tool shows its full description, with no parameter list", async () => {
      const tool = dialog.getByRole("button", { name: /^read\b/ })
      await tool.click()
      await expect(tool).toHaveAttribute("aria-expanded", "true")
      await expect(dialog.getByLabel("read parameters")).toHaveCount(0)
      // The same text the server gives the model, past its first sentence.
      const read = (await api("GET", "/agents/registry")).tools.find((t) => t.name === "read")
      expect(read.details.length).toBeGreaterThan(20)
      await expect(dialog.getByText(read.details.slice(0, 30), { exact: false })).toBeVisible()
    })
  } finally {
    // Also when a step failed: every journey after this one reads the stub's replies.
    setDefaultModel("local:stub")
  }

  await step("the stub is the default again", async () => {
    await expect.poll(async () => (await api("GET", "/agent/settings")).model).toBe("local:stub")
  })
}
