// Settings → Models → Models: one provider·model picker and the model's
// thinking levels, then the same for agents that edit and review and agents
// that explore, saved to settings.yaml; Settings → Tools lists the built-in
// tools with nothing to turn on.
// Feature notes: ../../features/default-model.md
import { readFileSync } from "node:fs"

export default async function defaultModel({ page, expect, step, open, phone, api, sandbox }) {
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const settingsYaml = () => readFileSync(`${sandbox}/config/settings.yaml`, "utf8")
  const openSection = async (name) => {
    await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await expect(dialog.getByRole("searchbox", { name: "Search settings" })).toBeVisible()
    await dialog.getByRole("button", { name, exact: true }).first().click()
    await expect(dialog.getByRole("heading", { name, level: 1 })).toBeVisible()
  }

  await step("Models opens on the default model, set to the stub", async () => {
    await api("PUT", "/agent/settings", { model: "local:stub", thinking_level: null, agent_model: null, explore_model: null })
    await openSection("Models & keys")
    await expect(dialog.getByRole("heading", { name: "Models", exact: true })).toBeVisible()
    await expect(dialog.getByRole("combobox").first()).toHaveValue(/stub/)
    // local:stub has no thinking levels in the drive registry.
    await expect(dialog.getByRole("radiogroup", { name: "Thinking level", exact: true })).toHaveCount(0)
  })

  await step("pick another provider's model from the one picker", async () => {
    const picker = dialog.getByRole("combobox").first()
    await picker.click()
    await picker.fill("anthropic")
    await page.getByRole("option", { name: /stub/ }).first().click()
    await expect.poll(async () => (await api("GET", "/agent/settings")).model).toBe("anthropic:stub")
    expect(settingsYaml()).toContain("model: anthropic:stub")
  })

  await step("its thinking levels show, and a pick is saved", async () => {
    const levels = dialog.getByRole("radiogroup", { name: "Thinking level", exact: true })
    await expect(levels).toBeVisible()
    await levels.getByRole("radio", { name: "High" }).click()
    await expect(levels.getByRole("radio", { name: "High" })).toBeChecked()
    await expect.poll(async () => (await api("GET", "/agent/settings")).thinking_level).toBe("high")
    expect(settingsYaml()).toContain("thinking_level: high")
  })

  await step("the agent layers start empty, each naming the model it falls back to", async () => {
    const agents = dialog.getByRole("combobox", { name: "Edit and review agents model" })
    const explore = dialog.getByRole("combobox", { name: "Explore agents model" })
    await expect(agents).toHaveValue("")
    await expect(agents).toHaveAttribute("placeholder", "Same as default model")
    await expect(explore).toHaveAttribute("placeholder", "Same as default model")
  })

  await step("an edit and review model is saved, and the explore picker then falls back to it", async () => {
    const agents = dialog.getByRole("combobox", { name: "Edit and review agents model" })
    await agents.click()
    await agents.fill("local")
    await page.getByRole("option", { name: /stub/ }).first().click()
    await expect.poll(async () => (await api("GET", "/agent/settings")).agent_model).toBe("local:stub")
    expect(settingsYaml()).toContain("agent_model: local:stub")
    await expect(dialog.getByRole("combobox", { name: "Explore agents model" })).toHaveAttribute("placeholder", "Same as edit and review")
  })

  await step("an explore model is saved with its own thinking level", async () => {
    const explore = dialog.getByRole("combobox", { name: "Explore agents model" })
    await explore.click()
    await explore.fill("anthropic")
    await page.getByRole("option", { name: /stub/ }).first().click()
    await expect.poll(async () => (await api("GET", "/agent/settings")).explore_model).toBe("anthropic:stub")
    const levels = dialog.getByRole("radiogroup", { name: "Explore agents thinking level" })
    await levels.getByRole("radio", { name: "Low" }).click()
    await expect.poll(async () => (await api("GET", "/agent/settings")).explore_thinking_level).toBe("low")
    expect(settingsYaml()).toContain("explore_model: anthropic:stub")
  })

  await step("Tools lists the built-in tools, with nothing to change", async () => {
    if (phone) await page.reload({ waitUntil: "load" })
    // Tools is its own row, under the Agent heading.
    await openSection("Tools")
    // On a phone the section list stays mounted under the page and is hidden
    // from assistive tech only once the push settles; read the page itself.
    const tools = dialog.getByRole("main")
    for (const group of ["Files", "Commands and web", "Planning and teamwork", "Extensions"]) {
      await expect(tools.getByRole("heading", { name: group })).toBeVisible()
    }
    await expect(dialog.getByText("read", { exact: true })).toBeVisible()
    await expect(dialog.getByRole("switch")).toHaveCount(0)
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

  await step("put the stub back as the default", async () => {
    await api("PUT", "/agent/settings", { model: "local:stub", thinking_level: null, agent_model: null, explore_model: null })
    expect((await api("GET", "/agent/settings")).model).toBe("local:stub")
  })
}
