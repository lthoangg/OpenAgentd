// Image generation as a plugin: the media-generation plugin (kept outside this
// repository) installs with its workspace and credentials permissions, takes
// its model from its settings form, and its generate_image tool, called
// through `mcp`, saves a PNG into the session's workspace with the OpenAI key
// saved under Models.
// Feature notes: ../../features/media-plugin.md
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs"

const KEY = "drive-openai-key"

export default async function mediaPlugin({ page, expect, step, open, send, newSessionInDemo, history, sessionId, modelRequests, modelUrl, run, sandbox, demo, api, phone }) {
  const source = process.env.MEDIA_PLUGIN_DIR || `${process.env.ROOT}/../plugins/plugins/media-generation`
  const folder = `${sandbox}/config/plugins/media-generation`
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const row = dialog.getByRole("listitem", { name: "media-generation" })

  await step("Reload in Settings → Plugins finds the plugin, with its workspace and credentials permissions", async () => {
    if (!existsSync(`${source}/plugin.json`)) throw new Error(`the media plugin is not at ${source}; set MEDIA_PLUGIN_DIR`)
    cpSync(source, folder, { recursive: true, force: true, filter: (p) => !p.includes("node_modules") })
    // The stub stands in for api.openai.com on loopback: let the copy reach it.
    const manifest = JSON.parse(readFileSync(`${folder}/plugin.json`, "utf8"))
    manifest.extensions["dev.openagentd"].permissions.net.push("127.0.0.1")
    writeFileSync(`${folder}/plugin.json`, JSON.stringify(manifest, null, 2))
    // Precondition: an OpenAI key saved under Models (what credentials.get reads).
    const saved = await api("GET", "/settings/providers/openai/credentials")
    if (!saved.credentials?.length) await api("POST", "/settings/providers/openai/credentials", { api_key: KEY })

    // Both widths share the server: clear what an earlier width saved, or the
    // form opens holding these values and Save stays off. On the first width
    // the plugin is not loaded yet and there is nothing to clear.
    await api("PUT", "/plugins/bundles/media-generation/settings", { values: { image_model: null, openai_base_url: null } }).catch(() => {})

    await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await dialog.getByRole("searchbox", { name: "Search settings" }).fill("plugins")
    await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: /^Plugin folders/ }).first().click()
    // A phone has no Reload (it cannot change a plugin folder): the computer rescans.
    if (phone) {
      await expect(dialog.getByRole("button", { name: "Reload" })).toHaveCount(0)
      await api("POST", "/plugins/reload")
      await page.reload()
      await page.getByRole("button", { name: "Settings", exact: true }).first().click()
      await dialog.getByRole("button", { name: /^Plugins/ }).first().click()
    } else {
      await dialog.getByRole("button", { name: "Reload" }).click()
    }
    // A plugin that runs says nothing about it; one that does not says why.
    await expect(row).toBeVisible()
    await expect(row.getByText(/couldn't start|failed/i)).toHaveCount(0)
    await row.getByRole("button").first().click()
    await expect(row.getByText("reads and writes files in the session's workspace")).toBeVisible()
    await expect(row.getByText("googlegenai", { exact: true })).toBeVisible()
  })

  await step("its settings form takes the image model and the API base URL", async () => {
    const form = row.getByRole("form", { name: "Settings of media-generation" })
    await form.getByLabel("Image model").fill("openai:gpt-image-1")
    await form.getByLabel("OpenAI API base URL").fill(modelUrl)
    await form.getByRole("button", { name: "Save" }).click()
    await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeVisible()
    const saved = await api("GET", "/plugins/bundles/media-generation/settings")
    expect(saved.values.image_model).toBe("openai:gpt-image-1")
    await page.keyboard.press("Escape")
  })

  await step("the agent's generate_image call saves the image into the workspace", async () => {
    await newSessionInDemo()
    const prompt = `a red cube ${run}`
    const args = { action: "call", server: "media-generation", tool: "generate_image", arguments: { prompt, filename: `cube-${run}` } }
    await send(`drive:mcp ${JSON.stringify(args)}`)
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")).toBeVisible({ timeout: 20_000 })
    // The file on disk is the stub's PNG.
    const file = `${demo}/cube-${run}.png`
    expect(existsSync(file)).toBe(true)
    expect(readFileSync(file).subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a")
    // The tool's answer is the Markdown the agent puts in its reply.
    const id = sessionId()
    const messages = (await history(id)).messages
    expect(JSON.stringify(messages)).toContain(`![${prompt}](cube-${run}.png)`)
    // OpenAI Images got the prompt and the saved key.
    const call = modelRequests().find((r) => r.protocol === "images" && r.request.prompt === prompt)
    expect(call?.request.model).toBe("gpt-image-1")
    expect(call?.authorization).toBe(`Bearer ${KEY}`)
  })

  await step("the reply shows the generated image", async () => {
    const image = page.getByRole("img", { name: `a red cube ${run}` }).last()
    await expect(image).toBeVisible({ timeout: 10_000 })
    // It loaded from the workspace: a broken image has no natural width.
    await expect.poll(() => image.evaluate((el) => el.complete && el.naturalWidth)).toBe(1)
  })
}
