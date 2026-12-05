/**
 * The session's run settings, as saved or not (``web/src/AGENTS.md`` → State
 * machines): model, thinking level and credential. The values themselves sit
 * in ``sessionModel``, ``sessionThinkingLevel`` and ``sessionCredentialId``
 * (they show a choice the moment it is made); ``runSettingsState`` says what
 * stands behind them.
 *
 * - ``confirmed``: the server has them, or a history page / accepted send
 *   just set them.
 * - ``local``: picked here and not saved (a new-session draft, a local
 *   edit, a save that failed and was rolled back). A history page does not
 *   overwrite them.
 * - ``saving``: a PATCH is out. ``confirmed`` is the last settings the
 *   server is known to hold: where a failed save puts the fields back.
 *
 * ``seq`` counts every move of the settings, so a reply knows whether it is
 * still the newest word (only the latest save may roll back or be adopted),
 * and a history load knows whether they moved while it was in flight.
 */
import { defineMachine } from '@/utils/machine'
import type { AgentStore, RunSettingsPatch } from './types'

export interface RunSettings {
  model: string | null
  thinkingLevel: string | null
  credentialId: string | null
}

export type SessionSettings =
  | { kind: 'confirmed'; seq: number }
  | { kind: 'local'; seq: number }
  | { kind: 'saving'; seq: number; confirmed: RunSettings }

export type SettingsEvent =
  /** The user picked settings that are not saved (a draft, or a local override). */
  | { type: 'edit' }
  /** A PATCH goes out; ``before`` is what the fields showed until now. */
  | { type: 'save'; before: RunSettings }
  /** Save ``seq`` succeeded; ``saved`` is what the server holds now. */
  | { type: 'saved'; seq: number; saved: RunSettings }
  /** Save ``seq`` failed. */
  | { type: 'failed'; seq: number }
  /** A send, or a page, put the settings in the server's hands. */
  | { type: 'confirm' }
  /** A switch to another session, or a new draft. */
  | { type: 'reset' }

export const SETTINGS_CONFIRMED: SessionSettings = { kind: 'confirmed', seq: 0 }

const next = (s: SessionSettings) => s.seq + 1
const toLocal = (s: SessionSettings): SessionSettings => ({ kind: 'local', seq: next(s) })
const toConfirmed = (s: SessionSettings): SessionSettings => ({ kind: 'confirmed', seq: next(s) })
const startSave = (s: SessionSettings, e: { before: RunSettings }): SessionSettings => ({
  kind: 'saving',
  seq: next(s),
  confirmed: s.kind === 'saving' ? s.confirmed : e.before,
})

export const settingsMachine = defineMachine<SessionSettings, SettingsEvent>('run settings', {
  confirmed: {
    edit: toLocal,
    save: startSave,
    // A reply to a save that a send, a switch or a newer edit already settled.
    saved: (s) => s,
    failed: (s) => s,
    confirm: toConfirmed,
    reset: toConfirmed,
  },
  local: {
    edit: toLocal,
    save: startSave,
    // A reply to a save a newer local edit replaced.
    saved: (s) => s,
    failed: (s) => s,
    confirm: toConfirmed,
    reset: toConfirmed,
  },
  saving: {
    // The save in flight is no longer the newest word: its reply is dropped.
    edit: toLocal,
    save: startSave,
    // Only the newest save is adopted; an older one only moves the rollback target.
    saved: (s, e) => (e.seq === s.seq ? { kind: 'confirmed', seq: s.seq } : { ...s, confirmed: e.saved }),
    // Only the newest save rolls back; the fields keep a newer choice.
    failed: (s, e) => (e.seq === s.seq ? { kind: 'local', seq: s.seq } : s),
    confirm: toConfirmed,
    reset: toConfirmed,
  },
})

/** The server holds what the fields show. */
export function isSettingsConfirmed(s: SessionSettings): boolean {
  return s.kind === 'confirmed'
}

/** The settings were not confirmed, or moved, since ``seq`` was read: a load fetched then must not overwrite them. */
export function settingsMovedSince(s: SessionSettings, seq: number): boolean {
  return s.kind !== 'confirmed' || s.seq !== seq
}

export type SettingsDraft = Pick<AgentStore, 'runSettingsState' | 'sessionModel' | 'sessionThinkingLevel' | 'sessionCredentialId'>

const settingsOf = (draft: SettingsDraft): RunSettings => ({
  model: draft.sessionModel,
  thinkingLevel: draft.sessionThinkingLevel,
  credentialId: draft.sessionCredentialId,
})

function writeSettings(draft: SettingsDraft, settings: RunSettings): void {
  draft.sessionModel = settings.model
  draft.sessionThinkingLevel = settings.thinkingLevel
  draft.sessionCredentialId = settings.credentialId
}

export function applySettings(draft: Pick<AgentStore, 'runSettingsState'>, event: SettingsEvent): void {
  draft.runSettingsState = settingsMachine.transition(draft.runSettingsState, event)
}

/** Show a choice at once and start its save; the fields it names change, the rest stay. */
export function applySettingsSave(draft: SettingsDraft, patch: RunSettingsPatch): void {
  const before = settingsOf(draft)
  if (patch.model !== undefined) draft.sessionModel = patch.model
  if (patch.thinkingLevel !== undefined) draft.sessionThinkingLevel = patch.thinkingLevel
  if (patch.credentialId !== undefined) draft.sessionCredentialId = patch.credentialId
  applySettings(draft, { type: 'save', before })
}

/** Save ``seq`` succeeded: adopt what the server holds, unless a newer save is out. */
export function applySettingsSaved(draft: SettingsDraft, seq: number, saved: RunSettings): void {
  const latest = draft.runSettingsState.kind === 'saving' && draft.runSettingsState.seq === seq
  applySettings(draft, { type: 'saved', seq, saved })
  if (latest) writeSettings(draft, saved)
}

/** Save ``seq`` failed: put the fields back only when it is the newest save. Returns whether it did. */
export function applySettingsFailed(draft: SettingsDraft, seq: number): boolean {
  const state = draft.runSettingsState
  const latest = state.kind === 'saving' && state.seq === seq
  applySettings(draft, { type: 'failed', seq })
  if (state.kind === 'saving' && latest) writeSettings(draft, state.confirmed)
  return latest
}
