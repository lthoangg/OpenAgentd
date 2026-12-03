import type { CSSProperties, Dispatch, RefObject } from 'react'
import { Check, CircleAlert, MessageCircleQuestion, X } from 'lucide-react'

import type { BubbleAction, VisibleBubble } from './bubbles'
import type { BubbleTone, PetBubble } from './state'

const TONE_LABEL: Record<BubbleTone, string> = {
  input: 'Needs you',
  done: 'Done',
  failed: 'Failed',
}

function ToneMark({ tone }: { tone: BubbleTone }) {
  const size = 12
  if (tone === 'input') return <MessageCircleQuestion size={size} aria-hidden="true" />
  if (tone === 'failed') return <CircleAlert size={size} aria-hidden="true" />
  return <Check size={size} aria-hidden="true" />
}

/** What a bubble says: its state, title and body. */
function BubbleWords({ bubble }: { bubble: PetBubble }) {
  return (
    <>
      <span className="pet-chip">
        <ToneMark tone={bubble.tone} />
        {TONE_LABEL[bubble.tone]}
      </span>
      <span className="pet-bubble-title">{bubble.title}</span>
      {bubble.body && <span className="pet-bubble-body">{bubble.body}</span>}
    </>
  )
}

interface BubbleProps {
  /** What shows above the pet; nothing when null. */
  visible: VisibleBubble
  bubbleRef: RefObject<HTMLDivElement | null>
  style: CSSProperties
  /** It opens below the pet (too near the top for it to fit above). */
  below: boolean
  dispatch: Dispatch<BubbleAction>
  onOpen: (bubble: PetBubble) => void
  onDismiss: (bubble: PetBubble) => void
}

/** The bubble over the pet: a question or the latest turn, or the list of what waits. */
export function Bubble({ visible, bubbleRef, style, below, dispatch, onOpen, onDismiss }: BubbleProps) {
  const bubbleSide = below ? ' pet-bubble--below' : ''
  if (visible?.type === 'bubble') {
    return (
      <div
        ref={bubbleRef}
        key={visible.bubble.id}
        className={`pet-bubble pet-bubble--${visible.bubble.tone}${bubbleSide}`}
        style={style}
        role="group"
        aria-label={TONE_LABEL[visible.bubble.tone]}
      >
        {/* The words are a live region of their own; the buttons are outside it. */}
        <div className="pet-bubble-text" role="status">
          <BubbleWords bubble={visible.bubble} />
        </div>
        {/* A bubble only tells: a click anywhere on it opens the session, where
          * the details (and any answer) are. Later sits above it. */}
        {visible.bubble.sessionId && (
          <button
            type="button"
            className="pet-bubble-open"
            aria-label={`Open ${visible.bubble.title}`}
            onClick={() => onOpen(visible.bubble)}
          />
        )}
        <button
          type="button"
          className="pet-bubble-close"
          aria-label={visible.bubble.tone === 'input' ? 'Later' : 'Dismiss'}
          onClick={() => onDismiss(visible.bubble)}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
    )
  }
  if (visible?.type === 'list') {
    return (
      <div
        ref={bubbleRef}
        className={`pet-bubble pet-bubble--list${bubbleSide}`}
        style={style}
        role="group"
        aria-label="Waiting and unread"
      >
        <button type="button" className="pet-bubble-close" aria-label="Close" onClick={() => dispatch({ type: 'toggleList' })}>
          <X size={14} aria-hidden="true" />
        </button>
        {/* Rows scroll inside a bubble that fits above the pet (BUBBLE_ROOM):
          * a long list used to run off the top of the screen, its × out of reach. */}
        <div className="pet-list-rows">
          {visible.questions.length > 0 && (
            <>
              <div className="pet-bubble-title pet-bubble-title--list">Needs you</div>
              {visible.questions.map((item) => (
                <div key={item.id} className="pet-list-row">
                  <span className={`pet-chip pet-chip--icon pet-bubble--${item.tone}`}>
                    <ToneMark tone={item.tone} />
                  </span>
                  <button type="button" className="pet-list-open" onClick={() => dispatch({ type: 'showQuestion', id: item.id })}>
                    {item.title}
                  </button>
                </div>
              ))}
            </>
          )}
          {visible.unread.length > 0 && (
            <>
              <div className={`pet-bubble-title pet-bubble-title--list${visible.questions.length > 0 ? ' pet-bubble-title--next' : ''}`}>
                {visible.unread.length} unread
              </div>
              {visible.unread.map((item) => (
                <div key={item.id} className="pet-list-row">
                  <span className={`pet-chip pet-chip--icon pet-bubble--${item.tone}`}>
                    <ToneMark tone={item.tone} />
                  </span>
                  <button type="button" className="pet-list-open" onClick={() => onOpen(item)}>
                    {item.title}
                  </button>
                  <button type="button" className="pet-list-dismiss" aria-label={`Dismiss ${item.title}`} onClick={() => onDismiss(item)}>
                    <X size={12} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    )
  }
  return null
}
