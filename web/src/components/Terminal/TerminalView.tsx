/**
 * TerminalView — thin attach/detach renderer over a store-owned terminal.
 *
 * The xterm instance and WebSocket live in `useTerminalStore` and OUTLIVE
 * this component: mounting attaches (or re-parents) the terminal's DOM
 * element into our container; unmounting detaches it without closing the
 * socket, so tab switches and panel closes keep the PTY session, its
 * scrollback, and running processes intact. Detached sessions are
 * auto-closed by the store's idle reaper after 15 minutes without input.
 *
 * The terminal runs **on the backend host**. When the app is connected
 * to an external/LAN server this is a shell on that machine, not the
 * local device — the exit/error copy and server-side folder picker make that explicit.
 *
 * Theme: follows the app's resolved light/dark theme live via
 * `useThemePreference`; the store swaps every session's palette so hidden
 * terminals wake up already matching.
 *
 * Font: a fixed Nerd Font stack at the app's Text size (`lib/terminal-font.ts`).
 *
 * `data-swipe-ignore` opts the surface out of mobile edge-swipe so
 * the terminal owns its touches. xterm.js 6 handles none, so
 * `useTerminalTouch` does: a tap brings the keyboard up, a drag scrolls, a
 * hold selects the word under the finger, and a hold then drag steers the
 * cursor with arrow keys (`TerminalSteerPad` shows the direction). The
 * selection is xterm's own (`use-terminal-touch-selection.ts`), with handles
 * and a bar of actions over it (`TerminalTouchSelection`), so Copy runs the
 * same code as a mouse selection on desktop.
 */

import { useCallback, useEffect, useReducer, useRef, useState } from 'react'

import { ActionSheet } from '@/components/ui/action-sheet'
import { Button } from '@/components/ui/button'
import { useIsMobile } from '@/hooks/use-mobile'
import { useKeyboardOpen } from '@/hooks/use-keyboard-open'
import { useTouchFirst } from '@/hooks/use-touch-first'
import { getPlatform } from '@/hooks/use-platform'
import { useThemePreference } from '@/hooks/useThemePreference'
import { copyText } from '@/lib/copy-text'
import { lazySurface } from '@/lib/lazy-surface'
import { cn } from '@/lib/utils'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import { getTerminalRuntime, terminalClosedMessage, useTerminalStore } from '@/stores/useTerminalStore'
import { closedReasonOf, shellErrorOf } from '@/stores/terminal-state'
import { terminalFontSize } from '@/lib/terminal-font'
import { readCommandFieldOn, TerminalCommandField, writeCommandFieldOn } from './TerminalCommandField'
import { TerminalContextMenu } from './TerminalContextMenu'
import { addToChatShortcutLabel } from './terminal-keys'
import { TerminalKeyBar } from './TerminalKeyBar'
import { TerminalSteerPad } from './TerminalSteerPad'
import { TerminalTouchSelection } from './TerminalTouchSelection'
import { addTerminalSelectionToChat, copyTerminalSelection, pasteIntoTerminal } from './terminal-actions'
import { touchMoreItems, type TerminalMenuAction } from './terminal-menu'
import { MENU_CLOSED, terminalMenuStep } from './terminal-menu-state'
import { stickyModifierTransform, type StickyModifiers } from './terminal-modifiers'
import type { SteerDirection } from './terminal-touch-steer'
import { useTerminalAutoFocus } from './use-terminal-autofocus'
import { useTerminalTouch } from './use-terminal-touch'
import { useTerminalTouchSelection } from './use-terminal-touch-selection'

// Opened on demand (⌘F), so it stays out of the startup bundle.
const TerminalFindBar = lazySurface(() => import('./TerminalFindBar'), 'TerminalFindBar')

interface TerminalViewProps {
  /** Store session id — obtained from `useTerminalStore.getState().open(...)`. */
  sessionId: string
}

export function TerminalView({ sessionId }: TerminalViewProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const meta = useTerminalStore((s) => s.sessions[sessionId])
  const status = meta?.shellState.kind ?? 'error'
  const handleReady = meta?.handleReady ?? false
  // Read on every render (each store change re-renders): a reconnect after an
  // idle close builds a new xterm, and the attach effect keys on which one.
  const handle = getTerminalRuntime(sessionId)?.handle ?? null
  const [modifiers, setModifiersState] = useState<StickyModifiers>({ ctrl: false, alt: false })
  const modifiersRef = useRef<StickyModifiers>({ ctrl: false, alt: false })
  const isMobile = useIsMobile()
  const touchFirst = useTouchFirst()
  const keyboardOpen = useKeyboardOpen()
  const [focusWithin, setFocusWithin] = useState(false)
  const [commandFieldOn, setCommandFieldOn] = useState(readCommandFieldOn)
  const commandFieldRef = useRef<HTMLInputElement>(null)
  const { resolved } = useThemePreference()
  const textSize = useDisplayPrefsStore((s) => s.textSize)
  // The one open menu: the touch ⋯ sheet or the pointer menu (terminal-menu-state).
  const [terminalMenu, sendMenu] = useReducer(terminalMenuStep, MENU_CLOSED)
  // The find bar while it shows: the query it opened on, and a count that
  // takes the focus back to it when it is asked for again.
  const [find, setFind] = useState<{ seed: string; signal: number } | null>(null)
  const [hasSelection, setHasSelection] = useState(false)
  const workspace = meta?.contextKey ?? null

  const setModifiers = useCallback((next: StickyModifiers) => {
    modifiersRef.current = next
    setModifiersState(next)
  }, [])

  // Keep every live terminal's palette in sync with the app theme.
  useEffect(() => {
    useTerminalStore.getState().syncTheme(resolved)
  }, [resolved])

  // The terminal reads at the app's Text size, live.
  useEffect(() => {
    useTerminalStore.getState().syncFontSize(terminalFontSize(textSize))
  }, [textSize])

  // Sticky Ctrl (terminal-modifiers.ts): the next key is sent with it, then
  // it releases. Registered on the store so it applies to keystrokes
  // from xterm's own onData wiring and to the key bar's keys alike.
  useEffect(() => {
    useTerminalStore.getState().setInputTransform(sessionId, stickyModifierTransform(
      () => modifiersRef.current,
      () => setModifiers({ ctrl: false, alt: false }),
    ))
    return () => {
      useTerminalStore.getState().setInputTransform(sessionId, (d) => d)
    }
  }, [sessionId, setModifiers])

  // Attach: re-parent the store-owned xterm DOM into our container.
  // Detach on unmount WITHOUT disposing — the session lives on.
  useEffect(() => {
    const el = containerRef.current
    if (!el || !handle) return

    const { term, fit } = handle
    if (term.element) {
      // Previously opened elsewhere — re-parent the existing DOM.
      el.appendChild(term.element)
    } else {
      term.open(el)
    }
    handle.enableWebgl?.()
    useTerminalStore.getState().setAttached(sessionId, true)

    let resizeTimer: ReturnType<typeof setTimeout> | null = null

    const refit = () => {
      try {
        fit.fit()
        // Debounce sending the WebSocket SIGWINCH resize event slightly so continuous
        // dragging or window resizing doesn't flood the backend PTY.
        if (resizeTimer !== null) clearTimeout(resizeTimer)
        resizeTimer = setTimeout(() => {
          resizeTimer = null
          try {
            useTerminalStore.getState().sendResize(sessionId, term.rows, term.cols)
          } catch {
            // session mid-teardown
          }
        }, 60)
      } catch {
        // container mid-unmount — ignore
      }
    }
    refit()

    const resizeObserver = new ResizeObserver(refit)
    resizeObserver.observe(el)
    // A mobile soft keyboard only changes visualViewport. Its height update
    // normally reaches this element through ResizeObserver, but that can lag
    // behind xterm's measurement in WKWebView. Refit in the same viewport
    // event so the terminal never keeps rows hidden behind the keyboard.
    const visualViewport = isMobile ? window.visualViewport : undefined
    visualViewport?.addEventListener('resize', refit)

    return () => {
      if (resizeTimer !== null) clearTimeout(resizeTimer)
      visualViewport?.removeEventListener('resize', refit)
      resizeObserver.disconnect()
      useTerminalStore.getState().setAttached(sessionId, false)
      handle.disableWebgl?.()
      // Detach the DOM so the next mount can re-parent it cleanly.
      if (term.element && term.element.parentElement === el) {
        el.removeChild(term.element)
      }
    }
    // Keyed on the handle, not the status: the xterm chunk loads on demand,
    // so the first mount runs before any handle exists, and a reconnect after
    // an idle close builds a new one. A status flip alone must not re-attach:
    // moving the DOM drops the focus out of the terminal (a new shell turns
    // connected just after it takes focus, and typing then went to the chat).
  }, [handle, isMobile, sessionId])

  // The keyboard came up for this terminal: show the prompt it types into,
  // above the keyboard, even when the output was scrolled back.
  useEffect(() => {
    if (!keyboardOpen || !focusWithin) return
    const frame = requestAnimationFrame(() => getTerminalRuntime(sessionId)?.handle?.term.scrollToBottom())
    return () => cancelAnimationFrame(frame)
  }, [focusWithin, keyboardOpen, sessionId])

  // Focus follows the user opening the terminal, not its status flipping
  // (busy, connected, reconnecting) while they type in the composer.
  useTerminalAutoFocus(handle?.term, containerRef)

  const openFind = useCallback(() => {
    const term = getTerminalRuntime(sessionId)?.handle?.term
    const selected = term?.hasSelection() ? term.getSelection() : ''
    // A one-line selection seeds the query, as in an editor.
    const seed = selected !== '' && selected.length <= 200 && !selected.includes('\n') ? selected : ''
    setFind((open) => ({ seed, signal: (open?.signal ?? 0) + 1 }))
  }, [sessionId])

  const closeFind = useCallback(() => {
    setFind(null)
    getTerminalRuntime(sessionId)?.handle?.term.focus()
  }, [sessionId])

  // Terminal-side events: the find chord, selection changes (for the Add to
  // chat button), and ⌘/Ctrl+click on a file path.
  useEffect(() => {
    const handle = getTerminalRuntime(sessionId)?.handle
    if (!handle) return
    const offFind = handle.onFindRequest?.(openFind)
    const selection = handle.term.onSelectionChange(() => setHasSelection(handle.term.hasSelection()))
    // Loaded on the first click: file links are never on the startup path.
    handle.setFileOpener?.((ref, cwd) => {
      void import('./terminal-file-open').then((module) => module.openTerminalFileLink(ref, cwd, workspace))
    })
    setHasSelection(handle.term.hasSelection())
    return () => {
      offFind?.()
      selection.dispose()
      handle.setFileOpener?.(null)
    }
  }, [handleReady, openFind, sessionId, status, workspace])

  const sendKey = useCallback(
    (data: string) => {
      useTerminalStore.getState().sendInput(sessionId, data)
      // A key never brings the keyboard up (only the keyboard key does).
      // With it up, the keyboard stays on the terminal, or on the command
      // field while one types there: the key goes to the shell (^C, history
      // arrows) and the field keeps the keyboard.
      if (keyboardOpen && document.activeElement !== commandFieldRef.current) getTerminalRuntime(sessionId)?.handle?.term.focus()
    },
    [keyboardOpen, sessionId],
  )

  const submitLine = useCallback((line: string) => {
    const term = getTerminalRuntime(sessionId)?.handle?.term
    if (!term) return
    // xterm's paste, as Run in terminal: bracketed, through the same input path.
    if (line !== '') term.paste(line)
    useTerminalStore.getState().sendInput(sessionId, '\r')
  }, [sessionId])

  const toggleCommandField = useCallback(() => {
    const next = !commandFieldOn
    setCommandFieldOn(next)
    writeCommandFieldOn(next)
    // The keyboard follows: into the new field, or back to the terminal.
    if (next) requestAnimationFrame(() => commandFieldRef.current?.focus())
    else getTerminalRuntime(sessionId)?.handle?.term.focus()
  }, [commandFieldOn, sessionId])

  /** Bring the soft keyboard up: into the command field when it is on. */
  const showKeyboard = useCallback(() => {
    if (commandFieldOn && commandFieldRef.current) commandFieldRef.current.focus()
    else getTerminalRuntime(sessionId)?.handle?.term.focus()
  }, [commandFieldOn, sessionId])

  const hideKeyboard = useCallback(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement && rootRef.current?.contains(active)) active.blur()
  }, [])

  const reconnect = useCallback(() => {
    useTerminalStore.getState().reconnect(sessionId)
  }, [sessionId])

  // Touch gestures on the surface, on a phone and on a tablet however wide
  // (a mouse never counts): a hold selects, its bar's ⋯ opens the sheet.
  const touchMenu = isMobile || touchFirst
  const { touchSelection, send: sendTouchSelection, handlers: touchHandlers, selectAll: touchSelectAll } = useTerminalTouchSelection(sessionId)
  // The direction a held finger steering the cursor last sent.
  const [steering, setSteering] = useState<SteerDirection | null>(null)
  useTerminalTouch({ enabled: touchMenu, sessionId, surfaceRef: containerRef, onSteer: setSteering, ...touchHandlers })
  // The sheet takes over from the bar: the selection it was over ends.
  const openMoreActions = useCallback(() => {
    sendTouchSelection({ type: 'clear' })
    sendMenu({ type: 'openActions' })
  }, [sendTouchSelection])

  const addToChat = useCallback(() => {
    const term = getTerminalRuntime(sessionId)?.handle?.term
    if (term && addTerminalSelectionToChat(term)) term.clearSelection()
  }, [sessionId])

  // One handler for every form of the menu (touch bar and sheet, pointer menu).
  const runMenuAction = useCallback((action: TerminalMenuAction) => {
    const term = getTerminalRuntime(sessionId)?.handle?.term
    if (!term) return
    // On touch an action ends the selection it was for (Select all makes one).
    if (touchMenu && action !== 'select-all') sendTouchSelection({ type: 'clear' })
    switch (action) {
      case 'copy':
        // Touch: the bar is gone by the time it is copied, so say "Copied".
        if (touchMenu) {
          if (term.hasSelection()) void copyText(term.getSelection())
        } else {
          void copyTerminalSelection(term)
        }
        break
      case 'paste':
        // term.paste, not raw input: it honours bracketed-paste mode.
        // With a pointer the terminal takes the keys after a paste; on touch
        // that would bring the keyboard up, which only its key does.
        void pasteIntoTerminal(term).then((pasted) => {
          if (pasted && !touchMenu) term.focus()
        })
        break
      case 'select-all':
        if (touchMenu) touchSelectAll()
        else term.selectAll()
        break
      case 'find':
        // After the menu has closed, so it does not take the focus back.
        window.setTimeout(openFind, 0)
        break
      case 'add-to-chat':
        addToChat()
        break
      case 'clear':
        useTerminalStore.getState().clear(sessionId)
        break
      case 'line-field':
        toggleCommandField()
        break
    }
  }, [addToChat, openFind, sendTouchSelection, sessionId, toggleCommandField, touchMenu, touchSelectAll])

  const search = getTerminalRuntime(sessionId)?.handle?.search
  // A phone always has the key bar; a tablet while its soft keyboard is up
  // for this terminal (with a hardware keyboard the soft one stays down).
  const showKeyBar = status === 'connected' && (isMobile || (touchFirst && keyboardOpen && focusWithin))

  return (
    <div
      ref={rootRef}
      className="flex h-full flex-col"
      data-swipe-ignore
      onFocus={() => setFocusWithin(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocusWithin(false)
      }}
    >
      {/* A phone keeps every column it can: 4px around the text, not 8. */}
      <div data-terminal-frame className={cn('relative min-h-0 flex-1 overflow-hidden bg-(--bg-page) dark:bg-(--color-surface)', isMobile ? 'p-1' : 'p-2')}>
        <div
          ref={containerRef}
          data-testid="terminal-surface"
          // Touch: the gestures are ours (no webview scroll or zoom), and a
          // hold opens our menu, not the webview's text selection and callout.
          className={cn('h-full w-full', touchMenu && 'touch-none select-none [-webkit-touch-callout:none]')}
          onContextMenu={(event) => {
            // Touch: the long press opens the sheet (useTerminalTouch). A
            // pointer: the terminal's menu, not the webview's menu for
            // xterm's hidden input.
            event.preventDefault()
            if (!touchMenu) sendMenu({ type: 'openContext', at: { x: event.clientX, y: event.clientY } })
          }}
        />
        {touchMenu && (
          <TerminalTouchSelection
            sessionId={sessionId}
            selection={touchSelection}
            send={sendTouchSelection}
            onAction={runMenuAction}
            onMore={openMoreActions}
          />
        )}
        {touchMenu && steering && <TerminalSteerPad direction={steering} />}
        {((find && search) || (!touchMenu && !find && hasSelection)) && (
          <div className={cn('absolute z-20 flex flex-col items-end gap-1', isMobile ? 'inset-x-1 top-1' : 'right-4 top-2')}>
            {find && search && (
              <TerminalFindBar
                search={search}
                theme={resolved}
                onClose={closeFind}
                initialQuery={find.seed}
                focusSignal={find.signal}
                wide={isMobile}
              />
            )}
            {!touchMenu && !find && hasSelection && (
              <Button
                type="button"
                size="sm"
                className="gap-1.5 bg-(--bg-card) shadow-(--shadow-depth)"
                title={`Add selection to chat (${addToChatShortcutLabel(getPlatform().os)})`}
                // Keep the terminal's selection and focus while pressing.
                onMouseDown={(event) => event.preventDefault()}
                onClick={addToChat}
              >
                Add to chat
              </Button>
            )}
          </div>
        )}
        {status === 'connecting' && (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-(--color-text-muted)">
            Connecting…
          </div>
        )}
        {status === 'error' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
            <p className="text-xs font-semibold text-(--color-text)">Terminal unavailable</p>
            {shellErrorOf(meta) && (
              <p className="text-xs text-(--color-text-muted)">{shellErrorOf(meta)}</p>
            )}
            <ReconnectButton onClick={reconnect} />
          </div>
        )}
        {status === 'exited' && (
          <div className="absolute inset-x-0 bottom-0 flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 bg-(--bg-page)/90 px-3 py-2 dark:bg-(--color-surface)/90 text-center text-xs text-(--color-text-muted)">
            {terminalClosedMessage(closedReasonOf(meta))}
            <ReconnectButton onClick={reconnect} />
          </div>
        )}
      </div>
      {showKeyBar && commandFieldOn && <TerminalCommandField onSubmit={submitLine} inputRef={commandFieldRef} />}
      {showKeyBar && (
        <TerminalKeyBar
          onKey={sendKey}
          ctrlArmed={modifiers.ctrl}
          onCtrlToggle={() => setModifiers({ ...modifiersRef.current, ctrl: !modifiersRef.current.ctrl })}
          // A tablet shows the bar only while its keyboard is up.
          keyboardUp={keyboardOpen || !isMobile}
          onToggleKeyboard={keyboardOpen || !isMobile ? hideKeyboard : showKeyboard}
        />
      )}

      <ActionSheet
        open={terminalMenu.kind === 'actions'}
        onClose={() => sendMenu({ type: 'close' })}
        title="Terminal"
        items={touchMoreItems(commandFieldOn).map((item) => ({
          id: item.action,
          label: item.label,
          separatorBefore: item.separatorBefore,
          run: () => runMenuAction(item.action),
        }))}
      />
      {terminalMenu.kind === 'context' && (
        <TerminalContextMenu
          at={terminalMenu.at}
          onDismiss={() => sendMenu({ type: 'close' })}
          hasSelection={getTerminalRuntime(sessionId)?.handle?.term.hasSelection() ?? hasSelection}
          os={getPlatform().os}
          onAction={runMenuAction}
        />
      )}
    </div>
  )
}

function ReconnectButton({ onClick }: { onClick: () => void }) {
  return (
    <Button type="button" size="sm" onClick={onClick}>
      Reconnect
    </Button>
  )
}
