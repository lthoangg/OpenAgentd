// The phone chat (redesign 6.5, gallery page 5): one canvas button in the
// header, one sheet for model and thinking, no Build / Plan switch, and plan
// comments sent from the plan without leaving it. At desktop width the model
// popover keeps to model and thinking too. Screens also go to STAGE_SHOTS/6.5 in both themes.
// Feature notes: ../../features/phone-chat.md
import { mkdirSync } from "node:fs"

const SHOTS = process.env.STAGE_SHOTS

export default async function phoneChat({ page, expect, step, phone, newSessionInDemo, send, run, history, sessionId }) {
  const width = phone ? 390 : 1440
  if (phone) await page.setViewportSize({ width: 390, height: 844 })
  const shot = async (name) => {
    if (!SHOTS) return
    mkdirSync(`${SHOTS}/6.5`, { recursive: true })
    for (const theme of ["dark", "light"]) {
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(250)
      await page.screenshot({ path: `${SHOTS}/6.5/${name}-${width}-${theme}.png` })
    }
    await page.emulateMedia({ colorScheme: null })
  }
  const chip = page.getByRole("button", { name: /^Model .*\. Change/ })

  await step("a chat in demo", async () => {
    await newSessionInDemo()
    await send(`Phone chat ${run}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): Phone chat ${run}`)).toBeVisible()
  })

  await step("a question keeps what it asks in view while the user writes an answer", async () => {
    const asked = `Which database for the coupons ${run}? Pick one, or write your own.`
    await send(`drive:ask_human ${JSON.stringify({ questions: [{ question: asked, header: "Database", options: [{ label: "Postgres", description: "Relational" }, { label: "SQLite", description: "One file" }, { label: "Redis", description: "In memory" }] }] })}`)
    const card = page.getByRole("group", { name: "Question" })
    await expect(card.getByText(asked)).toBeVisible()
    // Needs-you is orange on a phone; a wide screen keeps the composer's edge.
    const edge = await card.evaluate((e) => {
      const probe = document.createElement("span")
      probe.style.color = "var(--accent-orange-text)"
      e.append(probe)
      const orange = getComputedStyle(probe).color
      probe.remove()
      return getComputedStyle(e).borderTopColor === orange
    })
    expect(edge).toBe(phone)
    await card.getByText("Type your own answer", { exact: true }).click()
    await card.getByLabel("Your answer").fill(`Postgres, with a read replica for the audit log, because the team runs it already ${run}`)
    await expect(card.getByText(asked)).toBeInViewport()
    await expect(card.getByText("Nothing picked: Send skips this question.")).toHaveCount(0)
    await shot("question-own-answer")
    // The step's own screenshot comes after Send; keep the card as it looks while typing.
    await page.screenshot({ path: `${process.env.OUT_DIR}/phone-chat-${phone ? "phone" : "desktop"}-open-question.png` })
    await card.getByRole("button", { name: "Send" }).click()
    await expect(card).toHaveCount(0)
    await expect.poll(async () => JSON.stringify((await history(sessionId())).messages)).toContain(`read replica for the audit log, because the team runs it already ${run}`)
  })

  if (!phone) {
    await step("the desktop model menu keeps to the models", async () => {
      await chip.click()
      const picker = page.getByRole("dialog", { name: "Model" })
      await expect(picker).toBeVisible()
      await expect(picker.getByRole("radiogroup", { name: "Mode" })).toHaveCount(0)
      await page.keyboard.press("Escape")
    })
    return
  }

  await step("the header has one canvas button beside the title", async () => {
    const bar = page.locator("header").filter({ has: page.getByRole("button", { name: "Back to Sessions" }) })
    await expect(bar.getByRole("button")).toHaveCount(3)
    await expect(bar.getByRole("button", { name: "Canvas" })).toBeVisible()
    await shot("chat")
  })

  await step("the model sheet holds model and thinking; the deck has no Build / Plan switch", async () => {
    await chip.click()
    const sheet = page.getByRole("dialog", { name: "Model and thinking" })
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole("radiogroup", { name: "Mode" })).toHaveCount(0)
    await shot("model-sheet")
    await page.keyboard.press("Escape")
    await expect(sheet).toHaveCount(0)
    await expect(page.getByRole("button", { name: /Switch to (Plan|Build)/ })).toHaveCount(0)
  })

  const passage = `Seed the codes ${run}`
  await step("the agent submits a plan; the user comments on it in the canvas", async () => {
    await send(`drive:plan ${JSON.stringify({ action: "write", content: `# Coupons ${run}\n\n## Approach\n\n1. ${passage}\n2. Apply them before tax.\n\n**Done when:** a code takes its discount ${run}.`, submit: true })}`)
    await page.getByRole("button", { name: "Open plan" }).filter({ visible: true }).last().click()
    const line = page.getByText(passage, { exact: true })
    await expect(line).toBeVisible()
    await line.selectText()
    await page.getByRole("button", { name: "Comment on selection" }).click()
    await page.getByLabel("Comment", { exact: true }).fill(`After tax instead ${run}`)
    await page.getByRole("button", { name: "Add comment" }).click()
    await expect(page.getByRole("list", { name: "Comments on the plan" })).toContainText(`After tax instead ${run}`)
    await shot("plan-comment")
  })

  await step("Send posts the comment from the plan: the plan stays, the server has the message", async () => {
    await page.getByRole("button", { name: "Send 1 comment to the agent" }).click()
    await expect(page.getByRole("status").filter({ hasText: "Sent. The agent answers in the chat and revises the plan here." })).toBeVisible()
    // The sent comment no longer marks its passage, at once (CSS Custom Highlight API).
    expect(await page.evaluate(() => [...(globalThis.CSS?.highlights?.keys() ?? [])])).toEqual([])
    await expect(page.getByRole("complementary", { name: "Canvas" }).getByText(passage, { exact: true })).toBeVisible()
    // Still the canvas: its page bar's way out is ‹ Chat.
    await expect(page.getByRole("button", { name: "Back to Chat", exact: true })).toBeVisible()
    await expect.poll(async () => {
      const lead = await history(sessionId())
      return lead.messages.filter((m) => m.role === "user").pop()?.content ?? ""
    }).toContain(`After tax instead ${run}`)
    await shot("plan-sent")
  })
}
