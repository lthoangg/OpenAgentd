/**
 * The desktop pet's data, as the desktop shell sends it
 * (desktop/src-tauri/src/pet.rs), and the core of what it does: its pose.
 * Its walking and jumping are in motion.ts, its bubbles in bubbles.ts and
 * its window in frame.ts.
 */

export type PetCharacter = 'cat' | 'duck' | 'crab'
export type PetColour = 'orange' | 'paper' | 'bark' | 'blue'
export type PetSize = 'small' | 'medium' | 'large'
export type PetMovement = 'still' | 'calm' | 'playful' | 'chaotic'

/** What sets the characters apart besides their drawing. */
export interface CharacterTraits {
  label: string
  /** Its reply to a poke. */
  voice: string
  /** Walking speed against the cat's. */
  pace: number
  /** Walks sideways, so it never turns around. */
  sideways: boolean
}

export const CHARACTER_TRAITS: Record<PetCharacter, CharacterTraits> = {
  cat: { label: 'Cat', voice: 'Meow!', pace: 1, sideways: false },
  duck: { label: 'Duck', voice: 'Quack!', pace: 0.7, sideways: false },
  crab: { label: 'Crab', voice: 'Snip snip!', pace: 0.85, sideways: true },
}

export interface BubbleKinds {
  inputNeeded: boolean
  assistantDone: boolean
}

/** Settings → Desktop → Desktop pet (stored by the shell). */
export interface PetSettings {
  enabled: boolean
  character: PetCharacter
  colour: PetColour
  size: PetSize
  movement: PetMovement
  /** Notifications in the bubble instead of the system banner. */
  bubbles: boolean
  bubbleKinds: BubbleKinds
  showWhenFrontmost: boolean
  /** Jump onto other apps' windows (when playful or chaotic). */
  climb: boolean
  /**
   * Where it was dropped: a display, 0..1 across it, and 0..1 down it for
   * the height its feet stand at (missing in older settings: the bottom).
   */
  position: { display: string; x: number; y?: number } | null
}

export const DEFAULT_PET_SETTINGS: PetSettings = {
  enabled: false,
  character: 'cat',
  colour: 'orange',
  size: 'medium',
  movement: 'calm',
  bubbles: true,
  bubbleKinds: { inputNeeded: true, assistantDone: true },
  showWhenFrontmost: false,
  climb: true,
  position: null,
}

export interface PetStatus {
  running: number
  needsInput: number
  /** The sessions waiting on the user now; absent from older shells. */
  waiting?: WaitingQuestion[]
  /** Sessions that waited when their server was last reached (it can't be now). */
  held?: string[]
}

/** A session waiting on the user, as its question bubble shows it. */
export interface WaitingQuestion {
  /** The bubble id: one per session and question. */
  id: string
  sessionId: string
  sessionKey: string
  title: string
  body: string
  questionId?: string | null
}

export interface PetView {
  settings: PetSettings
  status: PetStatus
  shown: boolean
  /** The work area and the window's box in it, once the shell has placed the window. */
  area?: PetArea | null
  frame?: Box | null
}

export type BubbleTone = 'input' | 'done' | 'failed'

export interface PetBubble {
  /** The notification id. */
  id: string
  kind: string
  tone: BubbleTone
  sessionId: string | null
  title: string
  body: string
  /** A question's id, once the shell has read it from the server. */
  questionId?: string | null
}

// ── Size and timing ────────────────────────────────────────────────────────

/** The sprite at medium size, in CSS pixels. */
export const PET_WIDTH = 64
export const PET_HEIGHT = 48
/** Nothing happening for this long and the pet curls up to sleep. */
export const SLEEP_AFTER_MS = 5 * 60 * 1000

export const SIZE_SCALE: Record<PetSize, number> = { small: 0.75, medium: 1, large: 1.4 }

// Timings the CSS animations share (see --pet-fold, --pet-jump-*, --pet-land, --pet-dust).
/** Folding the laptop before a walk, or opening it after one (matches --pet-fold). */
export const FOLD_MS = 2000
/** A jump starts with the pet looking toward where it is going, then crouching to spring. */
export const JUMP_LOOK_MS = 350
export const JUMP_CROUCH_MS = 120
/** The squash after landing, and how long the dust puff stays (match --pet-land, --pet-dust). */
export const LAND_MS = 300
export const DUST_MS = 550

/** Running about: dashing back and forth, then standing a while panting. */
export type ZoomPhase = 'run' | 'pant'

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** The work area, in CSS px: the world the pet lives in ("area" pixels). */
export interface PetArea {
  width: number
  height: number
}

// ── Pose ───────────────────────────────────────────────────────────────────

export type PetPose = 'walk' | 'sit' | 'sleep' | 'work' | 'alert' | 'hop' | 'droop' | 'zoom' | 'pant' | 'fall'

/** A short reaction to a notification, shown over the pose. */
export type PetReaction = 'hop' | 'droop'

export function reactionFor(tone: BubbleTone): PetReaction | null {
  if (tone === 'done') return 'hop'
  if (tone === 'failed') return 'droop'
  return null
}

export interface PoseInput {
  status: PetStatus
  reaction: PetReaction | null
  /** Between walks, or set to stay put. */
  sitting: boolean
  /** Being dragged, its menu open, or a bubble up: it stands still. */
  held?: boolean
  zoom?: ZoomPhase | null
  /** Mid fall: the pose of that move (it sits after landing). */
  lift?: 'sit' | 'fall' | null
  idleMs: number
  reducedMotion: boolean
  movement: PetMovement
}

/**
 * What the pet does: a waiting question first, then a fresh reaction,
 * then working while an agent runs (at its laptop when sitting, carrying it
 * when walking); otherwise it runs about (zoomies), wanders, sits, and
 * sleeps after a long quiet spell.
 */
export function petPose({ status, reaction, sitting, held = false, zoom = null, lift = null, idleMs, reducedMotion, movement }: PoseInput): PetPose {
  if (status.needsInput > 0) return 'alert'
  if (lift && !reducedMotion && movement !== 'still') return lift
  if (reaction) return reaction
  if (status.running > 0) return reducedMotion || movement === 'still' || held || sitting ? 'work' : 'walk'
  if (idleMs >= SLEEP_AFTER_MS) return 'sleep'
  if (reducedMotion || movement === 'still' || held) return 'sit'
  if (zoom === 'run') return 'zoom'
  if (zoom === 'pant') return 'pant'
  if (sitting) return 'sit'
  return 'walk'
}
