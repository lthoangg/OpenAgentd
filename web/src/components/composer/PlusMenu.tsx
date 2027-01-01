/**
 * PlusMenu — the composer's "+": add things to the message (files, a file
 * mention, a snippet), open the commands and skills picker, ask a side
 * question, and the session's connectors (MCP servers), once the agent has one.
 *
 * MCP lives here rather than on the deck or in a settings overlay: a server
 * that works needs no attention, and one that does puts a dot on "+" and
 * opens this menu at its MCP section (as does ``/mcp``).
 */
import { useEffect, useId, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import type { SheetDetent } from '@/components/ui/_sheet'
import { MENU_ITEM_CLASS, MENU_SEPARATOR_CLASS } from '@/components/ui/menu/menu-styles'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useIsMobile } from '@/hooks/use-mobile'
import { lazySurface } from '@/lib/lazy-surface'
import { useAgentsQuery } from '@/queries/useAgentsQuery'
import { useMcpServersQuery } from '@/queries/useMcpQuery'
import { cn } from '@/lib/utils'
import { useUIStore } from '@/stores/useUIStore'
import { isOverlayOpen, plusMenuSectionOf } from '@/stores/overlay-state'
import { useMcpAttention } from './useMcpAttention'

// The server list shows only once "+" is open: it loads while the app is idle
// after it starts, or on first open.
const SessionMcpServers = lazySurface(() => import('@/components/SessionMcpServers'), 'SessionMcpServers')

/**
 * The phone sheet opens at medium, and a long MCP list pulls it up to large.
 * With the usual few rows it is shorter than medium and just fits them.
 */
const SHEET_DETENTS: SheetDetent[] = ['medium', 'large']

/** What the "+" menu can do to the draft; supplied by the composer. */
export interface ComposerActions {
  /**
   * Open a chooser: ``photos`` the photo library, ``files`` the document
   * picker (the phone apps' native ones, straight away), or with no kind the
   * browser's file input.
   */
  attach: (kind?: 'photos' | 'files') => void
  /** Type ``@`` or ``#`` at the caret and open its picker. */
  startToken: (token: '@' | '#') => void
  /** Replace the draft (``/btw `` for a side question) and focus it. */
  setDraft: (text: string) => void
}

export interface PlusMenuProps {
  actions: ComposerActions
  workspace: string | null
  disabled?: boolean
  /** Side questions answer from the session, so they need one. */
  canAskSideQuestion?: boolean
  /** The agent has snippets to insert. */
  hasSnippets?: boolean
}

export function PlusMenu({ actions, workspace, disabled = false, canAskSideQuestion = false, hasSnippets = true }: PlusMenuProps) {
  const isMobile = useIsMobile()
  const open = useUIStore((s) => isOverlayOpen(s, 'plusMenu'))
  const section = useUIStore((s) => plusMenuSectionOf(s.uiOverlay))
  const attention = useMcpAttention(workspace)
  const attentionId = useId()
  const setOpen = (next: boolean) => {
    const ui = useUIStore.getState()
    // A server waiting on the user is why the dot is there: the desktop list
    // opens scrolled to it. A phone's "+" always opens on its main page, whose
    // Connectors row says what waits (``/mcp`` still opens on Connectors).
    if (next) ui.openPlusMenu(attention.summary && !isMobile ? 'mcp' : null)
    else ui.closePlusMenu()
  }
  const run = (fn: () => void) => () => {
    setOpen(false)
    // Touch: now, inside the tap, so iOS raises the keyboard for the focus
    // the action gives (/btw, @, #) and opens the picker. Elsewhere after
    // the menu has handed focus back, so the action keeps it.
    if (isMobile) fn()
    else requestAnimationFrame(fn)
  }

  const trigger = (
    <Button
      type="button"
      variant="secondary"
      size="icon"
      disabled={disabled}
      aria-label="Add to message"
      aria-haspopup="dialog"
      aria-describedby={attention.summary ? attentionId : undefined}
      onClick={isMobile ? () => setOpen(!open) : undefined}
      // The run deck's steps (InputComposer → Send): explicit, since the
      // popover trigger a tablet gets carries no button touch floor.
      className="relative touch-hit rounded-full! aria-expanded:bg-(--color-border) aria-expanded:text-(--color-text) pointer-coarse:size-9"
    >
      <Plus size={16} aria-hidden="true" />
      {attention.summary && (
        <>
          <span
            data-mcp-attention=""
            aria-hidden="true"
            className="absolute top-1 right-1 size-1.5 rounded-full bg-(--accent-orange-text) ring-2 ring-(--bg-card)"
          />
          <span id={attentionId} hidden>{attention.summary}</span>
        </>
      )}
    </Button>
  )

  const content = (
    <PlusMenuItems
      touch={isMobile}
      workspace={workspace}
      scrollToMcp={section === 'mcp'}
      connectorsHint={attention.summary}
      onAttach={run(() => actions.attach())}
      onAttachPhotos={run(() => actions.attach('photos'))}
      onAttachFiles={run(() => actions.attach('files'))}
      onMention={run(() => actions.startToken('@'))}
      onSnippet={hasSnippets ? run(() => actions.startToken('#')) : undefined}
      onCommands={run(() => actions.setDraft('/'))}
      onSideQuestion={canAskSideQuestion ? run(() => actions.setDraft('/btw ')) : undefined}
    />
  )

  if (isMobile) {
    return (
      <>
        {trigger}
        <BottomSheet open={open} onClose={() => setOpen(false)} label="Add to message" detents={SHEET_DETENTS}>
          <div className="px-2 pb-3">{content}</div>
        </BottomSheet>
      </>
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={trigger} />
      <PopoverContent side="top" align="start" sideOffset={8} role="dialog" aria-label="Add to message" className="w-[min(22rem,calc(100vw-1rem))] gap-0 p-1">
        {content}
      </PopoverContent>
    </Popover>
  )
}

function PlusMenuItems({
  touch,
  workspace,
  scrollToMcp,
  connectorsHint,
  onAttach,
  onAttachPhotos,
  onAttachFiles,
  onMention,
  onSnippet,
  onCommands,
  onSideQuestion,
}: {
  touch: boolean
  workspace: string | null
  scrollToMcp: boolean
  /** What needs the user among the connectors, for the phone's Connectors row. */
  connectorsHint?: string | null
  onAttach: () => void
  /** Touch: the photo library and the document picker, each its own row. */
  onAttachPhotos?: () => void
  onAttachFiles?: () => void
  onMention: () => void
  onSnippet?: () => void
  /** Types ``/`` as the whole draft: the picker of commands and skills. */
  onCommands: () => void
  onSideQuestion?: () => void
}) {
  const agents = useAgentsQuery(workspace, Boolean(workspace))
  const agentServers = agents.data?.agents?.[0]?.mcp_servers ?? []
  // The project's own servers (`.agents/mcp.json`) belong here too.
  const projectServers = (useMcpServersQuery({ workspace }).data?.servers ?? []).filter((s) => s.project)
  const mcpRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (scrollToMcp) mcpRef.current?.scrollIntoView({ block: 'nearest' })
  }, [scrollToMcp])
  const row = cn(MENU_ITEM_CLASS, touch && 'min-h-(--phone-row) text-sm')
  const hint = 'ml-auto font-mono text-meta text-(--color-text-muted)'
  // No connector, no section: an empty heading takes no room. A typed
  // ``/connectors`` still opens it, where it says how to add one.
  const showConnectors = agentServers.length > 0 || projectServers.length > 0 || scrollToMcp
  // Touch: two parts (mockup J3). What to add to the message, then the
  // connectors, a page of their own inside the sheet.
  const [page, setPage] = useState<'add' | 'tools'>(scrollToMcp ? 'tools' : 'add')
  const mcp = (
    <SessionMcpServers
      variant="menu"
      agentServers={agentServers}
      workspace={workspace}
      onServersChanged={() => { void agents.refetch() }}
    />
  )
  if (touch && page === 'tools') {
    return (
      <div className="flex flex-col" data-plus-page="tools">
        <button type="button" className={row} onClick={() => setPage('add')}>
          <ChevronLeft size={12} className="size-3" aria-hidden="true" />
          Add to message
        </button>
        <div className={MENU_SEPARATOR_CLASS} role="separator" />
        {mcp}
      </div>
    )
  }
  return (
    <div className="flex flex-col">
      {touch && onAttachPhotos && onAttachFiles ? (
        <>
          <button type="button" className={row} onClick={onAttachPhotos}>
            Photos
          </button>
          <button type="button" className={row} onClick={onAttachFiles}>
            Files
          </button>
        </>
      ) : (
        <button type="button" className={row} onClick={onAttach}>
          Attach files…
        </button>
      )}
      <button type="button" className={row} onClick={onMention}>
        Mention a file
        <span className={hint}>@</span>
      </button>
      {onSnippet && (
        <button type="button" className={row} onClick={onSnippet}>
          Insert a snippet
          <span className={hint}>#</span>
        </button>
      )}
      <button type="button" className={row} onClick={onCommands}>
        Commands and skills
        <span className={hint}>/</span>
      </button>
      {onSideQuestion && (
        <button type="button" className={row} onClick={onSideQuestion}>
          {touch ? 'Ask aside' : 'Ask a side question'}
          <span className={hint}>/btw</span>
        </button>
      )}
      {!showConnectors ? null : touch ? (
        <>
          <div className={MENU_SEPARATOR_CLASS} role="separator" />
          <button type="button" className={row} onClick={() => setPage('tools')}>
            Connectors
            {connectorsHint && (
              <span className="ml-auto min-w-0 truncate text-meta text-(--accent-orange-text)">{connectorsHint}</span>
            )}
            <ChevronRight size={12} aria-hidden="true" className={cn('size-3', 'shrink-0 text-(--color-text-muted)', !connectorsHint && 'ml-auto')} />
          </button>
        </>
      ) : (
        // The session's connectors, apart from what adds to the message, on
        // the sidebar wash: the run picker's footer for the checked model.
        <div ref={mcpRef} data-plus-connectors="" className="mt-1 rounded-control bg-(--bg-sidebar) p-1">{mcp}</div>
      )}
    </div>
  )
}
