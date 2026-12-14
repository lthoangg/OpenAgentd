import { memo, useCallback, useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { queryKeys } from '@/queries/keys'
import { getCodingWorkspaceStatus } from '@/api/client'
import { AnimatedTitle } from '@/components/ui/animated-title'
import { cn } from '@/lib/utils'
import { Menu, PanelLeft, PanelRight } from 'lucide-react'
import { BottomSheet } from '@/components/ui/bottom-sheet'

import { IconButton } from '@/components/ui/icon-button'
import { PhoneNavBar } from '@/components/phone/PhoneNavBar'
import { AgentProfileTag } from './AgentProfileTag'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Skeleton } from '@/components/ui/skeleton'
import { hasWindowCaption, usePlatform, type OS } from '@/hooks/use-platform'
import { useToggleTween } from '@/hooks/useToggleTween'
import { PANEL_SLIDE_MS } from '@/components/ResizableAside'
import { APP_SHORTCUTS, shortcutLabel } from '@/lib/app-shortcuts'
import { createAltTapDetector, hasAppMenuButton, showAppMenu } from '@/lib/native-menu'
import { MobileHeaderAction } from './MobileHeaderAction'
import { SidebarButtons } from '@/components/Sidebar/SidebarStageHeader'
import { HeaderCrumb } from './HeaderCrumb'
import { useWorkspaceChangeCount } from './useWorkspaceChangeCount'
import type { CodingWorkspaceTreeChat, SessionSentFrom } from '@/api/types'
import { isChatWorkspacePath } from '@/queries/useChatWorkspace'
import { workspaceLabel } from '@/utils/workspace'

interface AgentChatHeaderProps {
  dragHandlers: HTMLAttributes<HTMLElement>
  isMacOverlay: boolean
  isMobile: boolean
  /**
   * Desktop stage: the sidebar panel is on screen, holding the sidebar
   * button and the traffic lights, so this header (inside the chat panel)
   * leaves both to it.
   */
  sidebarShown?: boolean
  /** While the sidebar is hidden: Search (the command palette) and New chat lead the header. */
  onSearch?: () => void
  onNewChat?: () => void
  /** Chats waiting on you, counted on the sidebar button while the sidebar is hidden. */
  needsYouCount?: number
  /** The chat that started this one: its name in the header opens it (``onOpenParent``). */
  parentSessionId?: string | null
  onOpenParent?: () => void
  /** The chat in another project that sent this one its work. */
  sentFrom?: SessionSentFrom | null
  onOpenSession?: (sessionId: string, workspace: string) => void
  workspace: string | null
  /** Chat entry from the workspace tree — labels the chat root as "Chat". */
  chatWorkspace?: CodingWorkspaceTreeChat | null
  /**
   * The workspace's display name from the workspace tree; a worktree or
   * subfolder gets its repository's name here and its own in ``checkoutName``.
   * Falls back to the path's label.
   */
  workspaceTitle?: string | null
  /** The worktree or subfolder name, shown as "repo (name)". */
  checkoutName?: string | null
  sessionTitle: string | null
  /** The agent profile the session runs as, when it is not the default one: shown small and muted beside the title. */
  agentProfile?: string | null
  /** The session is on its way and its title not known yet: a placeholder holds its place. */
  titlePending?: boolean
  onSidebarToggle: () => void
  /**
   * A phone's navigation stack: ‹ Sessions replaces the sidebar toggle and
   * the bar takes iOS's layout (see PhoneNavBar).
   */
  onBack?: () => void
  sessionId: string | null
  workspacePanel: null | 'changed' | 'files'
  onWorkspaceFiles: () => void
  /** Optional plugin status chips rendered beside the topbar actions. */
  pluginStatus?: ReactNode
}

/**
 * The macOS traffic lights' inset is one token, ``--spacing-mac-traffic-inset``
 * (index.css, shared with MacTitleBar). The sidebar toggle sits one 8px gap
 * past it, in the desktop cap and on the phone bar alike (there the bar takes
 * the inset and the left cluster's ``pl-2`` is the gap), so its glyph lands in
 * the same place on both.
 */
const MAC_TOGGLE_INSET_CLASS = 'pl-[calc(var(--spacing-mac-traffic-inset)+0.5rem)]'

/**
 * The 32px buttons that lead the header ring inside their box: the header is
 * 36px and clips overflow, so the outline 2px out lost its top and bottom.
 */
const HEADER_LEAD_FOCUS = 'focus-visible:ring-inset'

/** "3 changed files", for the canvas button's tip and description. */
function changedFilesLabel(count: number): string {
  return `${count} changed ${count === 1 ? 'file' : 'files'}`
}

/**
 * The canvas toggle at the header's end: shows or hides the canvas (⌘D).
 * Named "Canvas" and pressed while it shows; the tip says what a click does.
 * While it is hidden and the workspace has uncommitted changes, a count on
 * it says so (the Changes tab's count), and the tip and description name it.
 */
function CanvasToggle({ dockOpen, onClick, os, changeCount }: { dockOpen: boolean; onClick: () => void; os: OS; changeCount: number | null }) {
  const count = !dockOpen && changeCount ? changeCount : 0
  const changed = count > 0 ? changedFilesLabel(count) : undefined
  return (
    <span className="relative inline-flex">
      <IconButton
        label="Canvas"
        aria-description={changed}
        tooltip={`${dockOpen ? 'Hide' : 'Show'} canvas (${shortcutLabel(APP_SHORTCUTS.workspaceFiles, os)})${changed ? ` · ${changed}` : ''}`}
        size="md"
        pressed={dockOpen}
        onClick={onClick}
        className={HEADER_LEAD_FOCUS}
      >
        <PanelRight aria-hidden="true" />
      </IconButton>
      {count > 0 && (
        <span
          data-canvas-change-count=""
          aria-hidden="true"
          className="pointer-events-none absolute top-0 right-0 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-(--color-accent) px-1 font-mono text-meta leading-none text-(--bg-page) tabular-nums"
        >
          {count > 99 ? '99+' : count}
        </span>
      )}
    </span>
  )
}

/**
 * The desktop header's lead: the ☰ where the OS has no menu bar while the
 * sidebar shows, and the sidebar's buttons while it is hidden, after the
 * traffic lights' room.
 */
export function ChatHeaderLead({
  sidebarShown,
  isMacOverlay,
  os,
  onSidebarToggle,
  onSearch,
  onNewChat,
  needsYouCount = 0,
  altKey = true,
}: {
  sidebarShown: boolean
  isMacOverlay: boolean
  os: OS
  onSidebarToggle: () => void
  onSearch?: () => void
  onNewChat?: () => void
  needsYouCount?: number
  /** Whether its ☰ listens for the Alt tap (AppMenuButton). */
  altKey?: boolean
}) {
  // The sidebar's buttons fold in and out of the header as it hides and
  // shows, on its slide's timing, so the title glides with the chat panel
  // rather than stepping once the sidebar has gone. Kept mounted while
  // folding away.
  const leadFolding = useToggleTween(sidebarShown, PANEL_SLIDE_MS)
  return (
    <>
      {sidebarShown && hasAppMenuButton() && <div className="flex shrink-0 items-center pl-3"><AppMenuButton hidden={false} altKey={altKey} /></div>}
      {/* The fold: its one column slides between 0 and the buttons' width
          (``grid-template-columns``, a small box) and clips the buttons
          rather than squeezing them, quicker as the sidebar hides, as the
          sidebar's own slide is. */}
      <div
        data-header-fold=""
        className={cn(
          'grid shrink-0 overflow-clip transition-[grid-template-columns,opacity]',
          sidebarShown
            ? 'grid-cols-[minmax(0,0fr)] opacity-0 duration-(--motion-base) ease-(--ease-sheet)'
            : 'grid-cols-[minmax(0,1fr)] opacity-100 duration-(--motion-fast) ease-(--ease-in-out)',
        )}
      >
        {(!sidebarShown || leadFolding) && (
          <div
            data-header-lead=""
            inert={sidebarShown}
            // The sidebar's buttons, moved here while it is hidden (⌘B). The
            // traffic lights keep a native gap from them (they end 74px into the panel).
            className={cn('flex w-max items-center gap-0.5 pr-1', isMacOverlay ? MAC_TOGGLE_INSET_CLASS : 'pl-3')}
          >
            {hasAppMenuButton() && <AppMenuButton hidden={false} altKey={altKey} />}
            <SidebarButtons
              os={os}
              hideLabel="Show sidebar"
              onToggleSidebar={onSidebarToggle}
              onSearch={onSearch}
              onNewChat={onNewChat}
              needsYouCount={needsYouCount}
            />
          </div>
        )}
      </div>
    </>
  )
}

/**
 * ☰: the application menu where the OS menu bar is hidden (Windows, Linux),
 * opened at the button's bottom-left. A bare Alt tap opens it there too, the
 * way those platforms open a menu bar. A narrow window uses the phone layout,
 * whose ☰ is the sidebar drawer, so the button hides and Alt still works.
 */
function AppMenuButton({ hidden, altKey = true }: {
  hidden: boolean
  /** Listen for the bare Alt tap; one copy listens, so the canvas's copy of the lead does not. */
  altKey?: boolean
}) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const opening = useRef(false)
  const open = useCallback(() => {
    if (opening.current) return
    opening.current = true
    const rect = buttonRef.current?.getBoundingClientRect()
    void showAppMenu({ x: rect?.left ?? 8, y: rect?.bottom ?? 36 }).finally(() => {
      opening.current = false
    })
  }, [])
  useEffect(() => {
    if (!altKey) return
    const alt = createAltTapDetector(open)
    // Capture: a handler further in that stops the event must not hide the key.
    window.addEventListener('keydown', alt.onKeyDown, true)
    window.addEventListener('keyup', alt.onKeyUp, true)
    window.addEventListener('pointerdown', alt.onPointerDown, true)
    window.addEventListener('blur', alt.onBlur)
    return () => {
      window.removeEventListener('keydown', alt.onKeyDown, true)
      window.removeEventListener('keyup', alt.onKeyUp, true)
      window.removeEventListener('pointerdown', alt.onPointerDown, true)
      window.removeEventListener('blur', alt.onBlur)
    }
  }, [altKey, open])
  if (hidden) return null
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            ref={buttonRef}
            type="button"
            variant="quiet"
            size="icon-sm"
            onClick={open}
            aria-label="Application menu"
            aria-haspopup="menu"
            className={HEADER_LEAD_FOCUS}
          >
            <Menu size={14} aria-hidden="true" />
          </Button>
        }
      />
      <TooltipContent>Application menu (Alt)</TooltipContent>
    </Tooltip>
  )
}

export const AgentChatHeader = memo(function AgentChatHeader({
  dragHandlers,
  isMacOverlay,
  isMobile,
  sidebarShown = false,
  onSearch,
  onNewChat,
  needsYouCount = 0,
  parentSessionId = null,
  onOpenParent,
  sentFrom = null,
  onOpenSession,
  workspace,
  chatWorkspace = null,
  workspaceTitle = null,
  checkoutName = null,
  sessionTitle,
  agentProfile = null,
  titlePending = false,
  onSidebarToggle,
  onBack,
  sessionId,
  workspacePanel,
  onWorkspaceFiles,
  pluginStatus,
}: AgentChatHeaderProps) {
  const platform = usePlatform()
  const { os } = platform
  // Windows: this header is the title bar, and the page's caption buttons
  // (WindowCaptionButtons, fixed at the top right) take its last 3 × 46px.
  const captionInset = hasWindowCaption(platform)
  // The chat workspace reads as "Chat" rather than the home directory's
  // basename, on every label derived from the workspace path.
  const isChatWorkspace = isChatWorkspacePath(workspace, chatWorkspace)
  const repoName = workspace ? (workspaceTitle || workspaceLabel(workspace, chatWorkspace)) : ''
  const workspaceName = checkoutName ? `${repoName} (${checkoutName})` : repoName
  // The tooltip exists to disambiguate a truncated basename (two workspaces can
  // share one), so it keeps revealing the real path for project workspaces —
  // but never the home path for chat, whose label is already unambiguous.
  const workspaceTooltip = isChatWorkspace ? workspaceName : workspace
  const dockOpen = workspacePanel !== null
  const sidebarShortcut = shortcutLabel(APP_SHORTCUTS.sidebar, os)
  // The Changes tab's count, on the canvas button while the canvas is hidden.
  const changeCount = useWorkspaceChangeCount(workspace, isChatWorkspace)

  const leadButtons = (
    <>
      {hasAppMenuButton() && <AppMenuButton hidden={isMobile} />}
      {/* Toggles the desktop sidebar, or the drawer on mobile. */}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="quiet"
              size="icon-sm"
              onClick={() => {
                onSidebarToggle()
              }}
              aria-label="Toggle sidebar"
              className={HEADER_LEAD_FOCUS}
            >
              {/* Phones open a drawer (menu); desktop folds a rail (panel). */}
              {isMobile ? (
                <Menu size={14} aria-hidden="true" />
              ) : (
                <PanelLeft size={14} aria-hidden="true" />
              )}
            </Button>
          }
        />
        <TooltipContent>{`Toggle sidebar (${sidebarShortcut})`}</TooltipContent>
      </Tooltip>
    </>
  )

  if (!isMobile) {
    return (
      // Desktop: the top of the chat panel on the stage (StageLayout). The
      // sidebar button leads it only while the sidebar is hidden, after the
      // traffic lights (which sit over the sidebar while it shows).
      <header
        {...dragHandlers}
        className={cn(
          'flex h-(--spacing-app-header) shrink-0 items-stretch overflow-hidden',
          (isMacOverlay || captionInset) && 'select-none',
        )}
      >
        <ChatHeaderLead
          sidebarShown={sidebarShown}
          isMacOverlay={isMacOverlay}
          os={os}
          onSidebarToggle={onSidebarToggle}
          onSearch={onSearch}
          onNewChat={onNewChat}
          needsYouCount={needsYouCount}
        />
        {/* The title over the chat, then the Review panel's cap. The command
            palette has no button: ⌘K and the View menu open it. */}
        <div data-header-main="" className="flex min-w-0 flex-1 items-stretch">
          {/* project · chat title · repo (HeaderCrumb): the title takes the
              free width and shortens first; a double-click maximizes. */}
          <div data-header-title="" className="flex min-w-0 flex-1 items-center pr-2 pl-3">
            {workspace ? (
              <HeaderCrumb
                workspace={workspace}
                projectName={repoName}
                projectTooltip={workspaceTooltip ?? undefined}
                checkoutName={checkoutName}
                isChat={isChatWorkspace}
                sessionId={sessionId}
                sessionTitle={sessionTitle}
                agentProfile={agentProfile}
                parentSessionId={parentSessionId}
                onOpenParent={onOpenParent}
                sentFrom={sentFrom}
                onOpenSession={onOpenSession}
              />
            ) : null}
          </div>
          <div
            data-header-actions=""
            // Windows: the page's caption buttons (fixed at the top right)
            // take the last 3 × 46px of the window; while the canvas is
            // closed that is this header's end.
            className={cn('flex shrink-0 items-center justify-end gap-0.5 pl-1', captionInset && !dockOpen ? 'pr-34.5' : 'pr-1')}
          >
            {pluginStatus}
            {workspace && <CanvasToggle dockOpen={dockOpen} onClick={onWorkspaceFiles} os={os} changeCount={changeCount} />}
          </div>
        </div>
      </header>
    )
  }

  const phoneCount = workspacePanel === null && changeCount ? changeCount : 0
  const reviewAction = (
    <MobileHeaderAction
      Icon={PanelRight}
      label="Canvas"
      onClick={workspace ? onWorkspaceFiles : undefined}
      active={workspacePanel !== null}
      disabled={!workspace}
      badge={phoneCount}
      tooltip={phoneCount > 0 ? `Canvas · ${changedFilesLabel(phoneCount)}` : undefined}
    />
  )

  if (onBack) {
    return (
      <PhoneChatNavBar
        onBack={onBack}
        workspace={workspace}
        workspaceName={workspaceName}
        sessionId={sessionId}
        sessionTitle={sessionTitle}
        agentProfile={agentProfile}
        titlePending={titlePending}
        actions={reviewAction}
      />
    )
  }

  return (
    <header
      {...dragHandlers}
      // Phones: one bar, the middle given to the title. Its bottom line shows
      // only once the transcript scrolls under it (``data-transcript-scrolled``
      // on the shell, from AgentView), like an iOS navigation bar.
      className={cn(
        'mobile-safe-header grid h-(--spacing-app-header) shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center overflow-hidden border-b border-transparent bg-(--bg-page) transition-colors duration-(--motion-fast) in-data-[transcript-scrolled]:border-(--color-border) md:dark:bg-(--bg-sidebar)',
        isMacOverlay && 'select-none pl-(--spacing-mac-traffic-inset)',
        captionInset && 'select-none pr-34.5',
      )}
    >
        <div className={`mr-1 flex h-full min-w-0 items-center gap-1 pl-2 md:mr-2 ${isMacOverlay ? '' : 'md:pl-3'}`}>
          {leadButtons}
        </div>

        {/* Center: the session first, its workspace under it. */}
        <div className="flex min-w-0 justify-start overflow-hidden px-1">
            <div className="flex min-w-0 flex-col justify-center leading-tight">
              {titlePending ? (
                <>
                  <TitlePlaceholder />
                  {workspace ? <span className="truncate text-meta text-(--color-text-muted)">{workspaceName}</span> : null}
                </>
              ) : !workspace ? (
                <span className="truncate text-sm font-semibold text-(--color-text)">Choose a workspace</span>
              ) : (
                <>
                  <span className="flex min-w-0 items-baseline gap-1.5">
                    <span className="truncate text-sm font-semibold text-(--color-text)">
                      {sessionTitle ? <AnimatedTitle text={sessionTitle} sessionId={sessionId} /> : sessionId ? 'Untitled session' : 'New session'}
                    </span>
                    {agentProfile && <AgentProfileTag name={agentProfile} />}
                  </span>
                  <span className="truncate text-meta text-(--color-text-muted)">{workspaceName}</span>
                </>
              )}
            </div>
        </div>

        {/* Right cluster, as on desktop: the Review panel,
            whose "+" menu holds terminal, find file and scheduled tasks. Its
            pr-2 mirrors the left cluster's pl-2. */}
        <div data-header-cluster="end" className="flex min-w-0 items-center justify-self-end gap-0.5 pr-2 md:pr-1">
            {reviewAction}
        </div>
    </header>
  )
})

/**
 * The title's place while the session is on its way (Rulebook 10): a bar of
 * the title's height, not "Choose a workspace" or "Untitled session".
 */
function TitlePlaceholder() {
  return <Skeleton role="status" aria-label="Loading the session's title" data-title-placeholder="" className="my-0.5 h-3.5 w-32 max-w-full" />
}

/**
 * The phone stack's chat bar: ‹ Sessions, the title left-aligned (a tap
 * opens the session's info, with its branch), then its actions as direct
 * buttons.
 */
function PhoneChatNavBar({ onBack, workspace, workspaceName, sessionId, sessionTitle, agentProfile = null, titlePending = false, actions }: {
  onBack: () => void
  workspace: string | null
  workspaceName: string
  sessionId: string | null | undefined
  sessionTitle: string | null
  agentProfile?: string | null
  titlePending?: boolean
  actions: ReactNode
}) {
  const [infoOpen, setInfoOpen] = useState(false)
  const { data: status } = useQuery({
    queryKey: queryKeys.coding.status(workspace ?? ''),
    queryFn: ({ signal }) => getCodingWorkspaceStatus(workspace!, signal),
    enabled: !!workspace && infoOpen,
  })
  const branch = status?.is_git_repo ? status.branch : null
  const titleText = titlePending
    ? <TitlePlaceholder />
    : !workspace
    ? 'Choose a workspace'
    : sessionTitle ? <AnimatedTitle text={sessionTitle} sessionId={sessionId} /> : sessionId ? 'Untitled session' : 'New session'
  return (
    <>
      <PhoneNavBar
        separator="scrolled"
        titleAlign="start"
        back={{ label: 'Sessions', onBack }}
        title={sessionId ? (
          <span className="flex min-w-0 items-baseline gap-1.5">
          <Button
            type="button"
            variant="quiet"
            data-session-info-trigger=""
            onClick={() => setInfoOpen(true)}
            aria-label="Session info"
            // The bar's own title type: the button only adds the tap. No
            // phone button floor (``min-h-0!``): its 40px box under the
            // workspace line pushed the title up and the bar taller, and the
            // ghost's muted medium text read as a second subtitle. ``!``
            // throughout: ``cn`` does not merge, so these must beat the
            // ghost/size classes they repeat. ``before``: the tap target is
            // the bar's whole title block, workspace line included, and the
            // bar's hairline under it: 44px.
            className="block! h-auto! min-h-0! min-w-0! max-w-full truncate rounded-none! p-0! text-left font-semibold! text-[length:inherit]! leading-[inherit]! text-(--color-text)! before:absolute before:inset-0 before:-bottom-px hover:bg-transparent! active:bg-transparent! active:opacity-60"
          >
            {titleText}
          </Button>
          {agentProfile && <AgentProfileTag name={agentProfile} />}
          </span>
        ) : titleText}
        // A draft names its workspace on the chip below; the bar says it once there.
        subtitle={workspace && sessionId ? workspaceName : undefined}
        trailing={(
          <div data-header-cluster="end" className="flex items-center">
            {actions}
          </div>
        )}
      />
      <BottomSheet open={infoOpen} onClose={() => setInfoOpen(false)} label="Session info">
        <dl data-session-info="" className="flex flex-col px-4 pb-4 text-sm">
          <div className="flex min-h-11 items-center justify-between gap-4 border-b border-(--color-border) last:border-b-0">
            <dt className="text-(--color-text-muted)">Title</dt>
            <dd className="min-w-0 truncate text-(--color-text)">{sessionTitle || 'Untitled session'}</dd>
          </div>
          {workspace && (
            <div className="flex min-h-11 items-center justify-between gap-4 border-b border-(--color-border) last:border-b-0">
              <dt className="text-(--color-text-muted)">Workspace</dt>
              <dd className="min-w-0 truncate text-(--color-text)" title={workspace}>{workspaceName}</dd>
            </div>
          )}
          {branch && (
            <div className="flex min-h-11 items-center justify-between gap-4 border-b border-(--color-border) last:border-b-0">
              <dt className="text-(--color-text-muted)">Branch</dt>
              <dd data-session-branch="" className="min-w-0 truncate font-mono text-(--color-text)" title={branch}>{branch}</dd>
            </div>
          )}
        </dl>
      </BottomSheet>
    </>
  )
}
