/**
 * The pet's bubbles: the questions waiting on the user, the finished turn on
 * show, and the unread list behind the badge; and where a bubble sits.
 */
import { sessionKey } from '@/lib/session-key'

import type { PetBubble, PetStatus } from './state'

export const BUBBLE_WIDTH = 290
/** Room a bubble needs above the pet; with less it opens below. */
export const BUBBLE_ROOM = 200
/** A finished or failed turn fades after this long. */
export const BUBBLE_FADE_MS = 8000
/** Unread bubbles kept behind the badge. */
export const MAX_UNREAD = 6

// ── Bubbles ────────────────────────────────────────────────────────────────

export interface BubbleState {
  /** Questions waiting on the user, oldest first. They stay until answered. */
  questions: PetBubble[]
  /** Questions put off with "Later": folded behind the badge, still waiting. */
  later: string[]
  /** The finished or failed turn on show; it fades into `unread`. */
  current: PetBubble | null
  /** Faded or crowded-out bubbles, newest first, behind the badge. */
  unread: PetBubble[]
  /** The unread list is open (the pet was clicked). */
  listOpen: boolean
  /**
   * The sessions the last status said wait on the user (or held by an
   * outage): a question bubble goes once its session leaves this set.
   */
  waitingKeys: string[]
}

export const EMPTY_BUBBLES: BubbleState = { questions: [], later: [], current: null, unread: [], listOpen: false, waitingKeys: [] }

export type BubbleAction =
  | { type: 'notify'; bubble: PetBubble }
  | { type: 'fade'; id: string }
  | { type: 'dismiss'; id: string }
  | { type: 'showQuestion'; id: string }
  | { type: 'answered'; key: string }
  | { type: 'readSession'; key: string }
  /** `addMissing`: question bubbles are on, so a waiting session without one gets one. */
  | { type: 'status'; status: PetStatus; addMissing?: boolean }
  | { type: 'toggleList' }
  | { type: 'clearUnread' }
  | { type: 'clear' }

function pushUnread(unread: PetBubble[], bubble: PetBubble): PetBubble[] {
  return [bubble, ...unread.filter((u) => u.id !== bubble.id)].slice(0, MAX_UNREAD)
}

/** The question on the stage: the first one not put off. */
export function shownQuestion(state: Pick<BubbleState, 'questions' | 'later'>): PetBubble | null {
  return state.questions.find((q) => !state.later.includes(q.id)) ?? null
}

/** The questions folded behind the badge. */
export function hiddenQuestions(state: Pick<BubbleState, 'questions' | 'later'>): PetBubble[] {
  const shown = shownQuestion(state)
  return state.questions.filter((q) => q !== shown)
}

/**
 * Questions after a status: a bubble goes once its session stops waiting
 * (answered anywhere), but not while its server can't be reached (`held`).
 * A bubble the status has not confirmed yet (its notification beat the
 * list) stays, unless nothing waits at all. With `addMissing`, a waiting
 * session without a bubble gets one: it asked while the pet was hidden, or
 * before the page loaded. An older shell sends no list: nothing waiting
 * clears every question.
 */
function withWaiting(state: BubbleState, status: PetStatus, addMissing: boolean): BubbleState {
  if (!status.waiting) {
    return status.needsInput === 0 && state.questions.length > 0 ? { ...state, questions: [], later: [] } : state
  }
  const next = new Set([...status.waiting.map((w) => w.sessionKey), ...(status.held ?? [])])
  const before = new Set(state.waitingKeys)
  const keyOf = (q: PetBubble) => (q.sessionId ? sessionKey(q.sessionId) : null)
  const gone = (q: PetBubble) => {
    const key = keyOf(q)
    if (key && next.has(key)) return false
    return next.size === 0 || (key !== null && before.has(key))
  }
  const questions = state.questions.filter((q) => !gone(q))
  if (addMissing) {
    for (const w of status.waiting) {
      if (questions.some((q) => keyOf(q) === w.sessionKey)) continue
      questions.push({ id: w.id, kind: 'input_needed', tone: 'input', sessionId: w.sessionId, title: w.title, body: w.body, questionId: w.questionId ?? null })
    }
  }
  const waitingKeys = [...next]
  const same =
    questions.length === state.questions.length &&
    questions.every((q, i) => q === state.questions[i]) &&
    waitingKeys.length === state.waitingKeys.length &&
    waitingKeys.every((k) => before.has(k))
  if (same) return state
  const later = state.later.filter((id) => questions.some((q) => q.id === id))
  return { ...state, questions, later, waitingKeys, listOpen: state.listOpen && state.unread.length + questions.length > 0 }
}

export function bubbleReducer(state: BubbleState, action: BubbleAction): BubbleState {
  switch (action.type) {
    case 'notify': {
      const { bubble } = action
      if (state.questions.some((q) => q.id === bubble.id) || state.current?.id === bubble.id) return state
      if (bubble.tone === 'input') {
        // One question per session: a newer one replaces it (and is new, so
        // it shows even if the one it replaces was put off).
        const key = bubble.sessionId ? sessionKey(bubble.sessionId) : null
        const replaced = state.questions.filter((q) => key && q.sessionId && sessionKey(q.sessionId) === key).map((q) => q.id)
        const questions = [...state.questions.filter((q) => !replaced.includes(q.id)), bubble]
        const later = state.later.filter((id) => !replaced.includes(id))
        // A question takes the stage; what was on show waits behind the badge.
        const unread = state.current ? pushUnread(state.unread, state.current) : state.unread
        return { ...state, questions, later, current: null, unread, listOpen: false }
      }
      if (shownQuestion(state)) return { ...state, unread: pushUnread(state.unread, bubble) }
      const unread = state.current ? pushUnread(state.unread, state.current) : state.unread
      return { ...state, current: bubble, unread, listOpen: false }
    }
    case 'fade': {
      if (state.current?.id !== action.id) return state
      return { ...state, current: null, unread: pushUnread(state.unread, state.current) }
    }
    case 'dismiss': {
      // A question is never lost by dismissing it: "Later" folds it behind
      // the badge, where it waits until it is answered.
      if (state.questions.some((q) => q.id === action.id)) {
        return state.later.includes(action.id) ? state : { ...state, later: [...state.later, action.id], listOpen: false }
      }
      const unread = state.unread.filter((u) => u.id !== action.id)
      return {
        ...state,
        current: state.current?.id === action.id ? null : state.current,
        unread,
        listOpen: state.listOpen && unread.length + state.questions.length > 0,
      }
    }
    case 'showQuestion': {
      const question = state.questions.find((q) => q.id === action.id)
      if (!question) return state
      return {
        ...state,
        questions: [question, ...state.questions.filter((q) => q.id !== action.id)],
        later: state.later.filter((id) => id !== action.id),
        listOpen: false,
      }
    }
    case 'answered': {
      // Answered here or anywhere: the question is gone from every surface.
      const answered = state.questions.filter((q) => q.sessionId && sessionKey(q.sessionId) === action.key).map((q) => q.id)
      if (answered.length === 0) return state
      const questions = state.questions.filter((q) => !answered.includes(q.id))
      const unread = state.unread
      return {
        ...state,
        questions,
        later: state.later.filter((id) => !answered.includes(id)),
        listOpen: state.listOpen && unread.length + questions.length > 0,
      }
    }
    case 'readSession': {
      // Read somewhere else: its finished and failed turns go; a question
      // still waits on the user until it is answered.
      const about = (b: PetBubble | null) => Boolean(b?.sessionId && sessionKey(b.sessionId) === action.key)
      if (!about(state.current) && !state.unread.some(about)) return state
      const unread = state.unread.filter((u) => !about(u))
      return {
        ...state,
        current: about(state.current) ? null : state.current,
        unread,
        listOpen: state.listOpen && unread.length + state.questions.length > 0,
      }
    }
    case 'status':
      return withWaiting(state, action.status, action.addMissing ?? false)
    case 'toggleList':
      return { ...state, listOpen: !state.listOpen && state.unread.length + state.questions.length > 0 }
    case 'clearUnread':
      // Finished and failed turns only: a question still waits on you.
      return { ...state, current: null, unread: [], listOpen: false }
    case 'clear':
      return EMPTY_BUBBLES
  }
}

export type VisibleBubble =
  | { type: 'bubble'; bubble: PetBubble; fades: boolean }
  | { type: 'list'; questions: PetBubble[]; unread: PetBubble[] }
  | null

/** What shows above the pet: the open list, a question not put off, or the latest bubble. */
export function visibleBubble(state: BubbleState): VisibleBubble {
  if (state.listOpen && state.unread.length + state.questions.length > 0) {
    return { type: 'list', questions: state.questions, unread: state.unread }
  }
  const question = shownQuestion(state)
  if (question) return { type: 'bubble', bubble: question, fades: false }
  if (state.current) return { type: 'bubble', bubble: state.current, fades: true }
  return null
}

/** The badge count on the pet: unread bubbles plus questions behind the one on show (or put off). */
export function badgeCount(state: BubbleState): number {
  return state.unread.length + hiddenQuestions(state).length
}

/** What the badge says in words (it is a button): which of its items need you. */
export function badgeLabel(state: BubbleState): string {
  const waiting = hiddenQuestions(state).length
  const parts = [
    waiting > 0 ? `${waiting} ${waiting === 1 ? 'needs' : 'need'} you` : '',
    state.unread.length > 0 ? `${state.unread.length} unread` : '',
  ].filter(Boolean)
  return parts.join(', ')
}

/**
 * Dismissed bubbles about a session, "Later" questions too: `pet_dismiss` (pet.rs)
 * reports each seen and reads finished or failed turns away, never a question.
 */
export function reportOnDismiss(bubbles: PetBubble[]): string[] {
  return bubbles.filter((b) => b.sessionId).map((b) => b.id)
}

/** A bubble's left edge: over the pet, kept inside the strip. */
export function bubbleLeft(petX: number, stripWidth: number): number {
  return Math.round(Math.min(Math.max(8, petX - 12), Math.max(8, stripWidth - BUBBLE_WIDTH - 8)))
}

/** Whether the bubble opens below the pet: too near the top for it to fit above. */
export function bubbleBelow(petY: number): boolean {
  return petY < BUBBLE_ROOM
}
