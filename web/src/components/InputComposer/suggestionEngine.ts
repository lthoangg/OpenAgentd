/**
 * Suggestion-menu engine for InputComposer — owns the state, filtering, and
 * commit actions for all three picker menus (slash commands, `@`-mentions,
 * `#`-snippets).
 *
 * Only one menu can ever be open at a time (mention > snippet > slash
 * precedence — the ranges are mutually exclusive by construction in
 * InputComposer's handleChange/syncMention), so the engine models the open menu
 * as a single discriminated union (`SuggestionMenu`) plus one
 * highlighted-index state, instead of three parallel copies of the
 * index/refs/open/commit machinery.
 *
 * Split out of InputComposer.tsx (not `.tsx` itself — react-refresh forbids
 * non-component runtime exports from `.tsx` files) so the component only
 * has to wire this hook's output into `<InputComposerSuggestions>` (the render
 * half, in `suggestions.tsx`), pass the menu's keys to `handleMenuKeyDown`,
 * and set the active-mention window from its own `handleChange`.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { SlashCommand, SnippetCommand } from './commands'
import type { FileRef } from './mentions'
import {
  actionRows,
  filterMentions,
  filterSlashCommands,
  filterSnippetCommands,
} from './menus'

export type SuggestionRange = { start: number; end: number; query: string } | null

/**
 * The currently open picker menu. ``rows`` is what gets rendered (for slash
 * menus this includes non-interactive separator rows); ``selectable`` is what
 * keyboard navigation cycles through (rows minus separators).
 */
export type SuggestionMenu =
  | { kind: 'slash'; id: string; rows: SlashCommand[]; selectable: SlashCommand[] }
  /** A skill's actions after ``/<name> `` (``skill`` names it). */
  | { kind: 'action'; id: string; skill: string; rows: SlashCommand[]; selectable: SlashCommand[] }
  | { kind: 'snippet'; id: string; rows: SnippetCommand[]; selectable: SnippetCommand[] }
  | { kind: 'mention'; id: string; rows: FileRef[]; selectable: FileRef[] }

export type SuggestionRow = SlashCommand | SnippetCommand | FileRef

interface UseInputComposerSuggestionEngineOptions {
  value: string
  setValue: Dispatch<SetStateAction<string>>
  textareaRef: React.RefObject<HTMLTextAreaElement | null>
  resize: () => void
  slashCommands: SlashCommand[]
  snippetCommands: SnippetCommand[]
  fileRefs: FileRef[]
  onSnippetCommand?: (id: string) => Promise<string | null> | string | null
  onSlashCommand?: (id: string) => void
  setMentions: Dispatch<SetStateAction<string[]>>
  onSuggestionsMenuChange?: (open: boolean) => void
}

/** Helper hook for option button refs & auto-scrolling highlighted option into view. */
function useScrollOptionIntoView(open: boolean, index: number, count: number) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  useEffect(() => {
    refs.current.length = count
    if (!open) return
    refs.current[index]?.scrollIntoView({ block: 'nearest' })
  }, [open, index, count])
  return refs
}

export function useInputComposerSuggestionEngine({
  value,
  setValue,
  textareaRef,
  resize,
  slashCommands,
  snippetCommands,
  fileRefs,
  onSnippetCommand,
  onSlashCommand,
  setMentions,
  onSuggestionsMenuChange,
}: UseInputComposerSuggestionEngineOptions) {
  const [menuIndex, setMenuIndex] = useState(0)
  const [snippetRange, setSnippetRange] = useState<SuggestionRange>(null)
  const [mentionRange, setMentionRange] = useState<SuggestionRange>(null)
  // The action list: the draft Escape closed it on, and the draft ↑/↓ chose a
  // row on. Both lapse once the draft changes.
  const [actionsClosedOn, setActionsClosedOn] = useState<string | null>(null)
  const [actionsArmedOn, setActionsArmedOn] = useState<string | null>(null)

  const slashFilter = value.startsWith('/') && !value.includes(' ')
    ? value.slice(1).toLowerCase()
    : null

  // ── Filtering ──────────────────────────────────────────────────────────────

  const filteredSlashCommands = useMemo(
    () => filterSlashCommands(slashCommands, slashFilter),
    [slashCommands, slashFilter],
  )

  // ``/<skill> <query>``: the skill's actions, until a second space.
  const actionMatch = /^\/(\S+) (\S*)$/.exec(value)
  const actionSkill = actionMatch
    ? slashCommands.find((cmd) => cmd.actions?.length && (cmd.insertText ?? cmd.displayName ?? cmd.id) === actionMatch[1])
    : undefined
  const actionQuery = actionMatch ? actionMatch[2].toLowerCase() : ''
  const filteredActions = useMemo(
    () => (actionSkill ? filterSlashCommands(actionRows(actionSkill), actionQuery) : []),
    [actionSkill, actionQuery],
  )
  // No row is chosen until the user types or arrows, so a bare Enter sends ``/<skill>``.
  const actionsArmed = actionQuery !== '' || actionsArmedOn === value

  const selectableSlashCommands = useMemo(
    () => filteredSlashCommands.filter((cmd) => !cmd.isSeparator),
    [filteredSlashCommands],
  )

  const filteredSnippetCommands = useMemo(
    () => filterSnippetCommands(snippetCommands, snippetRange),
    [snippetCommands, snippetRange],
  )

  const filteredMentions = useMemo(
    () => filterMentions(fileRefs, mentionRange),
    [fileRefs, mentionRange],
  )

  // ── The single open menu ───────────────────────────────────────────────────

  const menu: SuggestionMenu | null = useMemo(() => {
    if (mentionRange !== null && filteredMentions.length > 0) {
      return { kind: 'mention', id: 'inputbar-mention-menu', rows: filteredMentions, selectable: filteredMentions }
    }
    if (snippetRange !== null && filteredSnippetCommands.length > 0) {
      return { kind: 'snippet', id: 'inputbar-snippet-menu', rows: filteredSnippetCommands, selectable: filteredSnippetCommands }
    }
    if (slashFilter !== null && filteredSlashCommands.length > 0) {
      return { kind: 'slash', id: 'inputbar-slash-menu', rows: filteredSlashCommands, selectable: selectableSlashCommands }
    }
    if (actionSkill && actionsClosedOn !== value && filteredActions.length > 0) {
      const selectable = filteredActions.filter((row) => !row.isSeparator)
      return { kind: 'action', id: 'inputbar-action-menu', skill: actionSkill.displayName ?? actionSkill.id, rows: filteredActions, selectable }
    }
    return null
  }, [mentionRange, filteredMentions, snippetRange, filteredSnippetCommands, slashFilter, filteredSlashCommands, selectableSlashCommands, actionSkill, actionsClosedOn, value, filteredActions])

  const selectableCount = menu?.selectable.length ?? 0
  const unarmedActions = menu?.kind === 'action' && !actionsArmed
  // -1: the action list is open with no row chosen yet.
  const activeIndex = unarmedActions ? -1 : selectableCount > 0 ? menuIndex % selectableCount : 0
  const optionRefs = useScrollOptionIntoView(menu !== null, activeIndex, selectableCount)

  // Reset the highlight when the menu switches kind — e.g. a caret-only move
  // from inside a `#snippet` token into an `@mention` token swaps menus
  // without a value change (which is what normally resets the index).
  const menuKind = menu?.kind
  useEffect(() => {
    setMenuIndex(0)
  }, [menuKind])

  // ── Commit actions ─────────────────────────────────────────────────────────

  const executeSlashCommand = useCallback((cmd: SlashCommand) => {
    if (cmd.isSeparator) return
    if (cmd.keepInputOpen) {
      const next = `/${cmd.insertText ?? cmd.displayName ?? cmd.id} `
      setValue(next)
      const el = textareaRef.current
      if (el) {
        requestAnimationFrame(() => {
          el.focus()
          // Keys typed before this frame have moved the caret on already.
          if (el.value === next) el.setSelectionRange(next.length, next.length)
          resize()
        })
      }
      return
    }
    setValue('')
    if (textareaRef.current) textareaRef.current.style.height = 'auto'
    onSlashCommand?.(cmd.id)
  }, [onSlashCommand, resize, setValue, textareaRef])

  const insertSnippet = useCallback(async (cmd: SnippetCommand) => {
    if (!snippetRange) return
    const rendered = await onSnippetCommand?.(cmd.id)
    if (rendered == null) return
    const before = value.slice(0, snippetRange.start)
    const after = value.slice(snippetRange.end)
    const body = rendered
    const spacerBefore = before && !/\s$/.test(before) && body ? ' ' : ''
    const spacerAfter = after && !/^\s/.test(after) && body ? ' ' : ''
    const next = before + spacerBefore + body + spacerAfter + after
    setValue(next)
    setSnippetRange(null)
    setMenuIndex(0)
    const el = textareaRef.current
    if (el) {
      const caret = before.length + spacerBefore.length + body.length
      requestAnimationFrame(() => {
        el.focus()
        el.setSelectionRange(caret, caret)
        resize()
      })
    }
  }, [onSnippetCommand, resize, setValue, snippetRange, textareaRef, value])

  const insertMention = useCallback((ref: FileRef) => {
    if (!mentionRange) return
    const el = textareaRef.current
    const display = ref.type === 'directory' ? `${ref.path}/` : ref.path
    const insertion = `@${display} `
    const before = value.slice(0, mentionRange.start)
    const after = value.slice(mentionRange.end)
    const next = before + insertion + after
    setValue(next)
    setMentions((prev) => prev.includes(ref.path) ? prev : [...prev, ref.path])
    setMentionRange(null)
    setSnippetRange(null)
    setMenuIndex(0)
    if (el) {
      const caret = before.length + insertion.length
      requestAnimationFrame(() => {
        el.focus()
        el.setSelectionRange(caret, caret)
        resize()
      })
    }
  }, [mentionRange, resize, setMentions, setValue, textareaRef, value])

  /** Commit a row from the currently open menu (mouse click or Enter/Tab). */
  const commit = useCallback((row: SuggestionRow) => {
    if (!menu) return
    if (menu.kind === 'slash' || menu.kind === 'action') executeSlashCommand(row as SlashCommand)
    else if (menu.kind === 'snippet') void insertSnippet(row as SnippetCommand)
    else insertMention(row as FileRef)
  }, [menu, executeSlashCommand, insertSnippet, insertMention])

  /** Commit the currently highlighted row. */
  const commitActive = useCallback(() => {
    if (!menu || menu.selectable.length === 0 || activeIndex < 0) return
    commit(menu.selectable[activeIndex])
  }, [menu, activeIndex, commit])

  /** Close the open menu (Escape). Slash keeps its legacy clear-the-draft behaviour. */
  const dismiss = useCallback(() => {
    if (!menu) return
    if (menu.kind === 'slash') setValue('')
    else if (menu.kind === 'action') setActionsClosedOn(value)
    else if (menu.kind === 'snippet') setSnippetRange(null)
    else setMentionRange(null)
  }, [menu, setValue, value])

  // ── Keyboard ───────────────────────────────────────────────────────────────

  /** ↑/↓ move the highlight, Enter/Tab commit it, Escape dismisses. True when the key was the menu's. */
  const handleMenuKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!menu || menu.selectable.length === 0) return false
    const count = menu.selectable.length
    if (unarmedActions) {
      // Enter sends the draft as typed; ↑/↓ start choosing; Tab takes the first row.
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setActionsArmedOn(value)
        setMenuIndex(e.key === 'ArrowDown' ? 0 : count - 1)
        return true
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        commit(menu.selectable[0])
        return true
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        dismiss()
        return true
      }
      return false
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setMenuIndex((i) => (i + 1) % count)
      return true
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setMenuIndex((i) => (i - 1 + count) % count)
      return true
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      commitActive()
      return true
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      dismiss()
      return true
    }
    return false
  }, [menu, unarmedActions, value, commit, commitActive, dismiss])

  // A touch keyboard's Return can arrive with no Enter keydown (Android sends
  // keyCode 229), only as a line-break input. React's onBeforeInput never
  // carries `inputType`, so the textarea is listened to natively. Where Enter
  // does arrive, handleMenuKeyDown prevents it and no input follows.
  const menuOpen = menu !== null && menu.selectable.length > 0 && !unarmedActions
  useEffect(() => {
    const el = textareaRef.current
    if (!el || !menuOpen) return
    const onBeforeInput = (e: InputEvent) => {
      if (e.inputType !== 'insertLineBreak' && e.inputType !== 'insertParagraph') return
      e.preventDefault()
      commitActive()
    }
    el.addEventListener('beforeinput', onBeforeInput)
    return () => el.removeEventListener('beforeinput', onBeforeInput)
  }, [textareaRef, menuOpen, commitActive])

  const suggestionsOpen = menu !== null
  useEffect(() => {
    onSuggestionsMenuChange?.(suggestionsOpen)
  }, [suggestionsOpen, onSuggestionsMenuChange])

  return {
    mentionRange,
    setMentionRange,
    setSnippetRange,

    menu,
    activeIndex,
    setMenuIndex,
    optionRefs,

    commit,
    handleMenuKeyDown,
  }
}
