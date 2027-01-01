// An image, a video and an audio file a reply embeds are drawn in the chat
// and play, named by a relative path or by the full path in the workspace.
// Feature notes: ../../features/chat-media.md
import { copyFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")

export default async function chatMedia({ page, expect, step, newSessionInDemo, send, run, demo }) {
  const root = realpathSync(demo)
  const folder = `media ${run}`
  mkdirSync(`${root}/${folder}`, { recursive: true })
  writeFileSync(`${root}/${folder}/pic.png`, PNG)
  for (const name of ["clip.mp4", "voice.m4a"]) copyFileSync(new URL(`../media/${name}`, import.meta.url), `${root}/${folder}/${name}`)
  const transcript = page.getByLabel("Transcript", { exact: true })
  const dir = encodeURIComponent(folder)
  const paths = { relative: dir, full: `${root}/${dir}` }

  /** Plays it muted (no sound on the machine running this) until time passes. */
  const plays = async (element) => {
    await element.evaluate(async (el) => { el.muted = true; await el.play() })
    await expect.poll(() => element.evaluate((el) => el.currentTime)).toBeGreaterThan(0)
  }

  try {
    await newSessionInDemo()
    for (const [kind, path] of Object.entries(paths)) {
      await step(`an image by ${kind} path is drawn`, async () => {
        await send(`![${kind} picture](${path}/pic.png)`)
        const image = transcript.getByRole("img", { name: `${kind} picture` })
        await expect(image).toBeVisible()
        await expect.poll(() => image.evaluate((el) => el.naturalWidth)).toBe(1)
      })
      await step(`a video by ${kind} path plays`, async () => {
        await send(`![${kind} clip](${path}/clip.mp4)`)
        const video = transcript.locator(`video[title="${kind} clip"]`)
        await expect(video).toBeVisible()
        await plays(video)
      })
      await step(`audio by ${kind} path shows its title and plays`, async () => {
        await send(`![${kind} voice](${path}/voice.m4a)`)
        const audio = transcript.getByLabel(`${kind} voice`, { exact: true })
        await expect(audio).toBeVisible()
        // Its title names it, once: no file name under the player.
        await expect(transcript.getByText(`${kind} voice`, { exact: true }).last()).toBeVisible()
        await expect(transcript.getByText("voice.m4a", { exact: true })).toHaveCount(0)
        await plays(audio)
        const fits = await audio.evaluate((el) => el.getBoundingClientRect().right <= window.innerWidth)
        expect(fits).toBe(true)
      })
    }
    await step("audio that is not there says so", async () => {
      await send(`![lost voice](${dir}/lost.m4a)`)
      await expect(transcript.getByTitle("lost voice")).toBeVisible()
      await expect(transcript.getByLabel("lost voice", { exact: true })).toHaveCount(0)
    })
  } finally {
    rmSync(`${root}/${folder}`, { recursive: true, force: true })
  }
}
