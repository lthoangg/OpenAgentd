// A turn that changed files through `shell` or `script` lists them under
// its reply ("N files changed"), from the workspace on disk, and each opens
// its diff in the canvas. While the canvas is hidden, its button counts the
// uncommitted files, and the desktop header line ends on "N changed", which
// opens Changes. The list survives a reload.
// Feature notes: ../../features/turn-changes.md
import { readFileSync } from "node:fs"

export default async function turnChanges({ page, expect, step, phone, newSessionInDemo, send, run, demo, api, history, open, sessionId }) {
  const shellFile = `shell-${run}.txt`
  const scriptFile = `script-${run}.txt`
  const transcript = page.getByLabel("Transcript")
  const finished = transcript.getByText("Stub (chat): the tool finished.")
  const filesButton = (label) => transcript.getByRole("button", { name: label, exact: true })
  const canvasButton = page.getByRole("button", { name: "Canvas", exact: true }).first()
  const uncommitted = async () => (await api("GET", `/agent/workspace/git-diff/files?workspace=${encodeURIComponent(demo)}`)).total
  const files = (n) => `${n} changed ${n === 1 ? "file" : "files"}`

  await step("a shell command writes a file and the reply lists it", async () => {
    await newSessionInDemo()
    await send(`drive:shell printf 'one\\ntwo\\n' > ${shellFile}`)
    await expect(finished).toHaveCount(1)
    expect(readFileSync(`${demo}/${shellFile}`, "utf8")).toBe("one\ntwo\n")
    await expect(filesButton("1 file changed, 2 lines added")).toBeVisible()
  })

  await step("the canvas button and the header count the uncommitted files", async () => {
    const total = await uncommitted()
    expect(total).toBeGreaterThan(0)
    if (phone) {
      await expect(canvasButton).toContainText(String(Math.min(total, 9) === total ? total : "9+"))
      return
    }
    await expect(canvasButton).toHaveAttribute("aria-description", files(total))
    await expect(page.getByRole("button", { name: `${files(total)}: open Changes`, exact: true })).toBeVisible()
  })

  await step("a script that writes through patch lists its file too", async () => {
    await send(`drive:script await tools.patch({ patch_text: "*** Begin Patch\\n*** Add File: ${scriptFile}\\n+from a script\\n*** End Patch" }); return "patched";`)
    await expect(finished).toHaveCount(2)
    await expect(filesButton("1 file changed, 1 line added")).toBeVisible()
  })

  await step("the list opens and a file opens its diff in the canvas", async () => {
    await filesButton("1 file changed, 1 line added").click()
    const list = transcript.getByRole("list", { name: "Files changed this turn" })
    await list.getByRole("button", { name: `Open diff for ${scriptFile}` }).click()
    const canvas = page.getByRole("complementary", { name: "Canvas" })
    await expect(canvas.getByText("from a script").first()).toBeVisible()
  })

  await step("after a reload each turn still lists its file", async () => {
    const id = sessionId()
    const recorded = (await history(id)).messages.flatMap((row) => row.extra?.changed_files ?? []).map((f) => f.path)
    expect(recorded).toEqual([shellFile, scriptFile])
    await open(`/${id}`)
    await expect(filesButton("1 file changed, 2 lines added")).toBeVisible()
    await expect(filesButton("1 file changed, 1 line added")).toBeVisible()
  })

  await step("the header's count opens Changes", async () => {
    if (phone) return
    const total = await uncommitted()
    const canvas = page.getByRole("complementary", { name: "Canvas" })
    if (await canvas.isVisible()) await canvasButton.click()
    await page.getByRole("button", { name: `${files(total)}: open Changes`, exact: true }).click()
    await expect(page.getByRole("complementary", { name: "Canvas" }).getByRole("region", { name: "Changes" })).toBeVisible()
  })
}
