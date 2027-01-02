/**
 * The Preview tab's address field. At rest it leads with the server's host,
 * the path muted after it; focused, it shows the whole address and suggests
 * the local addresses this chat mentioned and the ones opened here lately
 * (`preview-suggestions`).
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { MENU_ITEM_CLASS, MENU_PANEL_CLASS } from '@/components/ui/menu/menu-styles'
import { cn } from '@/lib/utils'
import { ErrorsChip } from './ErrorsChip'
import { type AddressSuggestion, type SuggestionGroup, addressParts, addressSuggestions, shortAddress } from './preview-suggestions'

const GROUP_TITLE: Record<SuggestionGroup, string> = {
  mentioned: 'Mentioned in this session',
  recent: 'Recent',
}

export function PreviewAddress({ url, phone, loading, errorCount = 0, onShowErrors, recent, mentioned, onSubmit, onEdit }: {
  /** The address the tab shows. */
  url: string
  phone: boolean
  /** A page is on its way: a sweep runs along the field's bottom edge. */
  loading: boolean
  /** Errors the page logged: a chip at the field's end says how many and opens the console. */
  errorCount?: number
  onShowErrors?: () => void
  /** Reads the workspace's recent addresses; asked each time the field is focused. */
  recent: () => string[]
  /** Reads the addresses the chat on screen named; asked each time the field is focused. */
  mentioned: () => string[]
  onSubmit: (raw: string) => void
  /** The text was edited: a message about the last address no longer applies. */
  onEdit: () => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [focused, setFocused] = useState(false)
  const [recentUrls, setRecentUrls] = useState<string[]>([])
  const [mentionedUrls, setMentionedUrls] = useState<string[]>([])
  /** The suggestion the arrow keys are on, or -1 for the typed text. */
  const [active, setActive] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)
  const listId = useId()
  // Focus swaps the short address for the whole one; select it once it is there.
  useEffect(() => {
    if (focused) inputRef.current?.select()
  }, [focused])

  const suggestions = useMemo(
    () => (focused ? addressSuggestions({ mentioned: mentionedUrls, recent: recentUrls, query: draft ?? '', current: url }) : []),
    [focused, mentionedUrls, recentUrls, draft, url],
  )
  const activeIndex = active < suggestions.length ? active : -1
  const parts = addressParts(url)
  const errorChip = !focused && errorCount > 0 && onShowErrors

  const leave = () => {
    setFocused(false)
    setDraft(null)
    setActive(-1)
    inputRef.current?.blur()
  }
  const choose = (suggestion: AddressSuggestion) => {
    onSubmit(suggestion.value)
    leave()
  }

  return (
    <form
      className={cn('relative min-w-0', phone ? 'order-first basis-full' : 'mx-1 flex-1')}
      onSubmit={(event) => {
        event.preventDefault()
        const picked = suggestions[activeIndex]
        if (picked) choose(picked)
        else {
          onSubmit(draft ?? url)
          // As in a browser, going to the address leaves the field (and closes a phone's keyboard).
          leave()
        }
      }}
    >
      <input
        ref={inputRef}
        aria-label="Preview address"
        aria-autocomplete="list"
        aria-controls={suggestions.length ? listId : undefined}
        aria-activedescendant={activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
        value={focused ? draft ?? url : shortAddress(url)}
        onChange={(event) => {
          setDraft(event.target.value)
          setActive(-1)
          onEdit()
        }}
        onFocus={() => {
          setRecentUrls(recent())
          setMentionedUrls(mentioned())
          setFocused(true)
        }}
        onBlur={() => {
          setFocused(false)
          setDraft(null)
          setActive(-1)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') leave()
          else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && suggestions.length) {
            event.preventDefault()
            const step = event.key === 'ArrowDown' ? 1 : -1
            // One step past either end is the typed text again.
            setActive((activeIndex + 1 + step + suggestions.length + 1) % (suggestions.length + 1) - 1)
          }
        }}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        inputMode="url"
        enterKeyHint="go"
        className={cn(
          'w-full min-w-0 border text-(--color-text) outline-none transition-colors',
          phone
            ? 'h-(--phone-row) rounded-full border-transparent bg-(--bg-key) px-4 text-center text-xs focus:border-(--color-text-muted) focus:text-left'
            : 'h-8 rounded-xs border-(--color-border) bg-(--bg-page) px-2 font-mono text-xs focus:border-(--color-text-muted) pointer-coarse:h-9',
          // At rest the parts below are drawn in place of the text; the value stays for assistive tech.
          !focused && 'text-transparent',
          errorChip && (phone ? 'pr-24' : 'pr-20'),
        )}
      />
      {!focused && (
        <p aria-hidden="true" data-address-at-rest="" className={cn('pointer-events-none absolute inset-0 flex min-w-0 items-center gap-2 text-xs', phone ? 'justify-center px-4' : 'px-2', errorChip && (phone ? 'pr-24' : 'pr-20'))}>
          <span className="max-w-full shrink-0 truncate text-(--color-text)">{parts.name}</span>
          {/* The name keeps its width; the rest takes what is left, cut from its start so the end of the path stays. */}
          {parts.rest && (
            <span dir="rtl" className="min-w-0 shrink-[100] truncate text-left text-(--color-text-muted)">
              <bdi>{parts.rest}</bdi>
            </span>
          )}
        </p>
      )}
      {errorChip && (
        <span className={cn('absolute top-1/2 flex -translate-y-1/2', phone ? 'right-3' : 'right-1.5')}>
          <ErrorsChip count={errorCount} onOpen={onShowErrors} />
        </span>
      )}
      {loading && (
        // Safari's way: a thin sweep along the field's bottom edge.
        <div role="progressbar" aria-label="Loading page" className={cn('pointer-events-none absolute bottom-px h-0.5 overflow-hidden rounded-full', phone ? 'inset-x-4' : 'inset-x-px')}>
          <div className="oa-loading-bar h-full w-2/5 rounded-full bg-(--color-text)/60" />
        </div>
      )}
      {suggestions.length > 0 && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Suggested addresses"
          // A press on a row must not blur the field before the click lands.
          onMouseDown={(event) => event.preventDefault()}
          className={cn(
            MENU_PANEL_CLASS,
            'absolute z-30 max-h-72 scroll-y overscroll-contain',
            // A phone's bar is at the bottom: the list opens upward, above the keyboard,
            // as wide as the pill. On a desktop the field can be narrow; the list
            // reaches over the tools beside it so page names stay readable.
            phone ? 'inset-x-0 bottom-full mb-1' : 'top-full left-0 mt-1 w-[max(100%,20rem)]',
          )}
        >
          {suggestions.map((suggestion, index) => (
            <li key={`${suggestion.group}:${suggestion.value}`} role="presentation" title={suggestion.label}>
              {suggestion.group !== suggestions[index - 1]?.group && (
                <p role="presentation" className="px-2 pt-2 pb-1 text-meta text-(--color-text-muted)">
                  {GROUP_TITLE[suggestion.group]}
                </p>
              )}
              <button
                type="button"
                id={`${listId}-${index}`}
                role="option"
                aria-label={suggestion.label}
                aria-selected={index === activeIndex}
                data-highlighted={index === activeIndex || undefined}
                tabIndex={-1}
                onClick={() => choose(suggestion)}
                className={cn(MENU_ITEM_CLASS, 'font-mono', phone && 'min-h-11')}
              >
                <span className="min-w-0 truncate">{suggestion.label}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  )
}
