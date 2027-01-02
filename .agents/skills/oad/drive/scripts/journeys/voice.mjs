// Talk into the message box: the first-use download, live words, stop, undo, Escape, Settings.
// Feature notes: ../../features/voice.md
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"

const CACHE = `${tmpdir()}/oad-drive-voice-models`

/** What is said: the system voice, as a WAV the page plays into its microphone. */
function speech(text) {
  const wav = `${CACHE}/${createHash("sha256").update(text).digest("hex").slice(0, 12)}.wav`
  if (!existsSync(wav)) {
    execFileSync("say", ["-v", "Samantha", "-o", `${wav}.aiff`, text])
    execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@48000", "-c", "1", `${wav}.aiff`, wav])
  }
  return readFileSync(wav).toString("base64")
}

/** A microphone that says `window.__say(wav)`; `window.__denied` refuses it. */
function fakeMicrophone() {
  let context, output
  navigator.mediaDevices.getUserMedia = async () => {
    if (window.__denied) throw new DOMException("denied", "NotAllowedError")
    context = new AudioContext()
    output = context.createMediaStreamDestination()
    await context.resume()
    window.__microphone = output.stream.getTracks()[0]
    return output.stream
  }
  window.__say = async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    const source = context.createBufferSource()
    source.buffer = await context.decodeAudioData(bytes.buffer)
    source.connect(output)
    source.start()
    await new Promise((resolve) => { source.onended = resolve })
  }
}

export default async function voice({ page, expect, step, phone, newSessionInDemo, run }) {
  if (process.platform !== "darwin") {
    console.log("  (voice needs macOS: it speaks with `say`)")
    return
  }
  mkdirSync(CACHE, { recursive: true })
  await page.addInitScript(fakeMicrophone)
  const requested = []
  // The real files, fetched once per machine; the app checks their hashes itself.
  await page.route("https://huggingface.co/**", async (route) => {
    const file = `${CACHE}/${new URL(route.request().url()).pathname.split("/").pop()}`
    requested.push(file)
    if (!existsSync(file)) writeFileSync(file, Buffer.from(await (await fetch(route.request().url())).arrayBuffer()))
    await route.fulfill({ body: readFileSync(file), headers: { "access-control-allow-origin": "*" } })
  })

  const box = page.getByRole("textbox", { name: "Message input" })
  const talk = page.getByRole("button", { name: "Talk", exact: true })
  const stop = page.getByRole("button", { name: "Stop and keep the text" })
  const say = (text) => page.evaluate((wav) => window.__say(wav), speech(text))

  await step("a new chat has a microphone beside Send", async () => {
    await newSessionInDemo()
    await expect(talk).toBeVisible()
  })

  await step("the first use offers languages with their size, and has downloaded nothing", async () => {
    await talk.click()
    await expect(page.getByRole("button", { name: "Download English" })).toBeVisible()
    await expect(page.getByText("33.7 MB")).toBeVisible()
    expect(requested).toEqual([])
  })

  await step("English downloads", async () => {
    await page.getByRole("button", { name: "Download English" }).click()
    await expect(page.getByRole("button", { name: "Start talking" })).toBeVisible({ timeout: 120_000 })
    expect(requested.length).toBe(2)
  })

  await step("speech appears while it is spoken, after what was typed", async () => {
    await page.getByRole("button", { name: "Start talking" }).click()
    await expect(stop).toBeVisible()
    await box.fill(`${run}: `)
    const spoken = say("Please refactor the authentication module and add tests.")
    await expect(box).toHaveValue(/refactor/i, { timeout: 15_000 })
    await expect(page.locator("[data-live-word]").first()).toBeVisible()
    await spoken
    await expect(box).toHaveValue(new RegExp(`^${run}: please refactor the authentication module and add tests`, "i"))
    await expect(page.getByRole("group", { name: "Voice input" })).toContainText(/0:0[2-9]EN/)
  })

  await step("the square stops it, the microphone goes off and the words stay", async () => {
    await stop.click()
    await expect(talk).toBeVisible()
    await expect(box).toHaveValue(/add tests\.$/)
    expect(await page.evaluate(() => window.__microphone.readyState)).toBe("ended")
  })

  await step(phone ? "a second dictation, cancelled with ×, leaves the draft as it was" : "a second dictation, cancelled with Escape, leaves the draft as it was", async () => {
    const before = await box.inputValue()
    if (phone) await talk.click()
    else await page.keyboard.press("Meta+;")
    await expect(stop).toBeVisible()
    await say("Then forget about this part.")
    await expect(box).not.toHaveValue(before)
    if (phone) await page.getByRole("button", { name: "Cancel and put the text back" }).click()
    else await page.keyboard.press("Escape")
    await expect(talk).toBeVisible()
    await expect(box).toHaveValue(before)
  })

  await step("Send while talking sends the finished words", async () => {
    await box.fill("")
    await talk.click()
    await expect(stop).toBeVisible()
    await say("Tell me a short story.")
    await page.getByRole("button", { name: "Send message" }).click()
    await expect(page.getByRole("main").getByText(/^Tell me a short story\.$/i).first()).toBeVisible()
    await expect(box).toHaveValue("")
  })

  await step("a model that loads for over 30 s ends the dictation, and its words stay with the reason", async () => {
    let load
    const held = new Promise((resolve) => { load = resolve })
    await page.route("**/tinyasr*.bin*", async (route) => {
      await held
      await route.continue()
    })
    await page.reload() // a page that holds no engine yet
    await newSessionInDemo()
    await talk.click()
    // The button loads in its place; the wide control waits for the model.
    await expect(page.getByRole("button", { name: "Cancel, dictation is loading" })).toBeVisible()
    await expect.poll(() => page.evaluate(() => window.__microphone?.readyState)).toBe("live")
    await page.waitForTimeout(1000)
    await expect(page.getByRole("group", { name: "Voice input" })).toHaveCount(0)
    await say("Keep every word of this sentence.")
    await expect(page.getByRole("button", { name: "Finishing the last words" })).toBeVisible({ timeout: 40_000 })
    await expect.poll(() => page.evaluate(() => window.__microphone.readyState)).toBe("ended")
    await expect(box).toHaveValue("")
    load()
    await expect(page.getByRole("alert").filter({ hasText: "Your message was cut short" })).toBeVisible({ timeout: 30_000 })
    await expect(box).toHaveValue(/^Keep every word of this sentence\.$/i)
  })

  await step("a click while the model loads cancels", async () => {
    await page.keyboard.press("Escape")
    await box.fill("")
    await page.reload()
    await newSessionInDemo()
    await talk.click()
    await page.getByRole("button", { name: "Cancel, dictation is loading" }).click()
    await expect(talk).toBeVisible()
    await expect(box).toHaveValue("")
  })

  await step("a refused microphone says so at the button", async () => {
    await page.keyboard.press("Escape")
    await box.fill("")
    await page.evaluate(() => { window.__denied = true })
    await talk.click()
    await expect(page.getByRole("alert").filter({ hasText: "The microphone is not allowed" })).toBeVisible()
    await page.keyboard.press("Escape")
  })

  await step("Settings → Voice shows what is here, and Remove frees it", async () => {
    await page.keyboard.press("Meta+,")
    const settings = page.getByRole("dialog", { name: "Settings" })
    await settings.getByRole("button", { name: /^Voice/ }).click()
    await expect(settings.getByRole("heading", { name: "On this device" })).toBeVisible()
    await settings.getByRole("button", { name: "Remove English" }).click()
    await expect(settings.getByRole("heading", { name: "On this device" })).toHaveCount(0)
    await expect(settings.getByRole("button", { name: "Download English" })).toBeVisible()
  })
}
