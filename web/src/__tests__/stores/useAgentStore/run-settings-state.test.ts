/**
 * The run-settings machine (``stores/useAgentStore/run-settings-state.ts``):
 * its table, and the rule that only the latest save may roll the settings back.
 */
import { describe, it, expect } from "bun:test"
import { IllegalTransition } from "@/utils/machine"
import {
  SETTINGS_CONFIRMED,
  applySettingsFailed,
  applySettingsSave,
  applySettingsSaved,
  isSettingsConfirmed,
  settingsMachine,
  settingsMovedSince,
  type RunSettings,
  type SettingsDraft,
} from "@/stores/useAgentStore/run-settings-state"

const s = (model: string | null, credentialId: string | null = null): RunSettings => ({ model, thinkingLevel: null, credentialId })

function draftOf(settings: RunSettings): SettingsDraft {
  return {
    runSettingsState: SETTINGS_CONFIRMED,
    sessionModel: settings.model,
    sessionThinkingLevel: settings.thinkingLevel,
    sessionCredentialId: settings.credentialId,
  }
}

describe("run settings machine", () => {
  it("lists exactly these moves", () => {
    expect(settingsMachine.moves()).toEqual([
      ["confirmed", "edit"],
      ["confirmed", "save"],
      ["confirmed", "saved"],
      ["confirmed", "failed"],
      ["confirmed", "confirm"],
      ["confirmed", "reset"],
      ["local", "edit"],
      ["local", "save"],
      ["local", "saved"],
      ["local", "failed"],
      ["local", "confirm"],
      ["local", "reset"],
      ["saving", "edit"],
      ["saving", "save"],
      ["saving", "saved"],
      ["saving", "failed"],
      ["saving", "confirm"],
      ["saving", "reset"],
    ])
  })

  it("counts every move of the settings in seq", () => {
    let st = settingsMachine.transition(SETTINGS_CONFIRMED, { type: "edit" })
    expect(st).toEqual({ kind: "local", seq: 1 })
    st = settingsMachine.transition(st, { type: "save", before: s("a") })
    expect(st).toEqual({ kind: "saving", seq: 2, confirmed: s("a") })
    st = settingsMachine.transition(st, { type: "reset" })
    expect(st).toEqual({ kind: "confirmed", seq: 3 })
  })

  it("a second save keeps the first one's rollback target", () => {
    let st = settingsMachine.transition(SETTINGS_CONFIRMED, { type: "save", before: s("a") })
    st = settingsMachine.transition(st, { type: "save", before: s("b") })
    expect(st).toEqual({ kind: "saving", seq: 2, confirmed: s("a") })
  })

  it("a local edit makes the save in flight stale", () => {
    const saving = settingsMachine.transition(SETTINGS_CONFIRMED, { type: "save", before: s("a") })
    const st = settingsMachine.transition(saving, { type: "edit" })
    expect(st.kind).toBe("local")
    expect(settingsMachine.transition(st, { type: "failed", seq: 1 })).toBe(st)
    expect(settingsMachine.transition(st, { type: "saved", seq: 1, saved: s("x") })).toBe(st)
  })

  it("ignores a stale reply after the settings were confirmed or reset", () => {
    expect(settingsMachine.transition(SETTINGS_CONFIRMED, { type: "failed", seq: 5 })).toBe(SETTINGS_CONFIRMED)
    expect(settingsMachine.transition(SETTINGS_CONFIRMED, { type: "saved", seq: 5, saved: s("x") })).toBe(SETTINGS_CONFIRMED)
  })

  it("a send's confirmation ends a save in flight", () => {
    const saving = settingsMachine.transition(SETTINGS_CONFIRMED, { type: "save", before: s("a") })
    expect(settingsMachine.transition(saving, { type: "confirm" })).toEqual({ kind: "confirmed", seq: 2 })
  })

  it("settingsMovedSince tells a load that settings changed under it", () => {
    const fetched = SETTINGS_CONFIRMED
    expect(settingsMovedSince(fetched, fetched.seq)).toBe(false)
    const edited = settingsMachine.transition(fetched, { type: "edit" })
    expect(settingsMovedSince(edited, fetched.seq)).toBe(true)
    expect(isSettingsConfirmed(edited)).toBe(false)
  })

  it("refuses an event it does not know", () => {
    expect(() => settingsMachine.transition(SETTINGS_CONFIRMED, { type: "teleport" } as never)).toThrow(IllegalTransition)
  })
})

describe("save helpers", () => {
  it("the latest failure rolls the fields back to the last confirmed settings", () => {
    const draft = draftOf(s("a"))
    applySettingsSave(draft, { model: "b" })
    expect(draft.sessionModel).toBe("b")
    const seq = draft.runSettingsState.seq
    expect(applySettingsFailed(draft, seq)).toBe(true)
    expect(draft.sessionModel).toBe("a")
  })

  it("an older failure leaves a newer choice alone", () => {
    const draft = draftOf(s("a"))
    applySettingsSave(draft, { model: "b" })
    const first = draft.runSettingsState.seq
    applySettingsSave(draft, { model: "c" })
    expect(applySettingsFailed(draft, first)).toBe(false)
    expect(draft.sessionModel).toBe("c")
  })

  it("an older success adopts nothing but moves the rollback target", () => {
    const draft = draftOf(s("a"))
    applySettingsSave(draft, { model: "b" })
    const first = draft.runSettingsState.seq
    applySettingsSave(draft, { model: "c" })
    const second = draft.runSettingsState.seq
    applySettingsSaved(draft, first, s("b"))
    expect(draft.sessionModel).toBe("c")
    applySettingsFailed(draft, second)
    expect(draft.sessionModel).toBe("b")
  })

  it("the latest success adopts the server's settings and confirms them", () => {
    const draft = draftOf(s("a"))
    applySettingsSave(draft, { model: "b" })
    applySettingsSaved(draft, draft.runSettingsState.seq, s("b", "cred"))
    expect(draft.runSettingsState.kind).toBe("confirmed")
    expect(draft.sessionCredentialId).toBe("cred")
  })
})
