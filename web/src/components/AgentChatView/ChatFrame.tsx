import type { HTMLAttributes } from 'react'
import { useHealthQuery } from '@/queries'
import { StageLayout } from '@/components/stage/StageLayout'
import { PhoneStack } from '@/components/phone/PhoneStack'
import { ServersScreen } from '@/components/phone/LazyServersScreen'
import { PhoneDashboard } from '@/components/Dashboard/LazyPhoneDashboard'

export interface PhoneStackState {
  atSessions: boolean
  onBack: () => void
  /** Servers is on top (Sessions and the chat are pushed off it). */
  atServers?: boolean
  /** From Sessions down to Servers (‹ Servers, the edge swipe, Android Back). */
  onBackToServers?: () => void
  /** From Servers up to the Sessions of the server in use. */
  onOpenSessions?: () => void
  /** The Dashboard is pushed over Sessions (on top, or under the chat it opened). */
  dashboardShown?: boolean
  /** From the Dashboard back to Sessions. */
  onLeaveDashboard?: () => void
  /** The chat's ‹ names where it goes: "Sessions" or "Dashboard". */
  backLabel?: string
}

interface ChatFrameProps {
  phoneStack?: PhoneStackState
  /** The phone's edge swipe and Back may pop to Sessions. */
  backEnabled: boolean
  header: React.ReactNode
  sidebar: React.ReactNode
  /**
   * The desktop stage (``StageLayout``): the header is inside the chat
   * panel (the caller puts it there), so the frame draws none.
   */
  stage?: boolean
  /** ``useTauriDrag``'s handlers, for the bare stage. */
  dragHandlers?: HTMLAttributes<HTMLElement>
  /** The chat column and the Review panel. */
  children: React.ReactNode
}

/**
 * The workbench around the chat. Desktop: the stage, with the sidebar, the
 * chat and the canvas as floating panels. A narrow mouse window: the header
 * over the sidebar drawer and the chat. A phone: a navigation stack, the sidebar as the
 * Sessions screen with the chat, header and all, pushed over it; and that
 * stack is itself the page of a second one, over the Servers screen. The
 * Dashboard is a third, inside the first's root: Sessions with the Dashboard
 * pushed over it, so a chat opened there pops back to it. Only one stack
 * takes the edge swipe and Back at a time: the chat's while a chat is
 * pushed, the Dashboard's while it is on top, Servers' while Sessions is.
 */
export function ChatFrame({ phoneStack, backEnabled, header, sidebar, stage = false, dragHandlers, children }: ChatFrameProps) {
  // Swiping left on Servers opens Sessions only while a server answers.
  const connected = useHealthQuery().isSuccess
  const body = <div className="relative flex min-h-0 flex-1 overflow-hidden">{children}</div>
  if (!phoneStack && stage) {
    return <StageLayout sidebar={sidebar} dragHandlers={dragHandlers}>{children}</StageLayout>
  }
  if (!phoneStack) {
    return (
      <>
        {header}
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {sidebar}
          {children}
        </div>
      </>
    )
  }
  const dashboardShown = Boolean(phoneStack.dashboardShown)
  const atServers = Boolean(phoneStack.atServers)
  const { onBackToServers, onOpenSessions, onLeaveDashboard } = phoneStack
  const sessionsStack = (
    <PhoneStack
      // Always the same tree, so Sessions never remounts when the Dashboard first loads.
      root={onLeaveDashboard ? (
        <PhoneStack
          root={sidebar}
          page={<PhoneDashboard shown={dashboardShown} active={phoneStack.atSessions && !atServers} onBack={onLeaveDashboard} />}
          pushed={dashboardShown}
          onBack={onLeaveDashboard}
          backEnabled={backEnabled && phoneStack.atSessions && !atServers}
        />
      ) : sidebar}
      page={<div className="flex h-full flex-col">{header}{body}</div>}
      pushed={!phoneStack.atSessions}
      onBack={phoneStack.onBack}
      backEnabled={backEnabled}
    />
  )
  // Servers loads (and pings its servers) while it is on top or one swipe
  // away under Sessions, so a swipe back reveals the real list, not the
  // panel's placeholder rows; under a chat it rests.
  return (
    <div className="relative min-h-0 flex-1">
      {onBackToServers && onOpenSessions ? (
        <PhoneStack
          root={<ServersScreen active={phoneStack.atSessions} onOpenSessions={onOpenSessions} />}
          page={sessionsStack}
          pushed={!atServers}
          onBack={onBackToServers}
          backEnabled={backEnabled && phoneStack.atSessions && !atServers && !dashboardShown}
          onForward={backEnabled ? onOpenSessions : undefined}
          forwardBlocked={!connected}
        />
      ) : sessionsStack}
    </div>
  )
}
