/**
 * useSlashCommands — slash-command / snippet assembly and dispatch for the
 * composer.
 *
 * Owns:
 *   - Fetching user-defined commands + snippets (workspace-scoped queries).
 *   - Assembling the ``SlashCommand[]`` / ``SnippetCommand[]`` lists the
 *     ``InputComposer`` renders in its picker (built-ins + backend-discovered).
 *   - Dispatching a picked or typed slash command (``stop`` / ``btw`` /
 *     ``summarize`` / ``undo`` / ``redo`` / ``redo-all`` / ``new`` / ``init`` /
 *     ``onboard`` / ``connectors``, and the typed-only ``model`` / ``think`` — agent lifecycle
 *     actions read straight off ``useAgentStore.getState()`` since they're
 *     one-shot imperative calls, not part of the render subscription).
 *     ``onboard`` only opens the form (``useOnboardStore``); the form sends
 *     ``/onboard`` plus the answers as typed, and the server loads the skill
 *     of that name. The backend lists that skill as a command too: the menu
 *     keeps its own row and drops the skill's.
 *   - Expanding a user-defined ``/command`` at submit time by rendering it
 *     server-side (``expandUserCommand``), used by the composer to swap the
 *     typed shorthand for its full body before sending. A skill's ``/name``
 *     is sent as typed: the server loads the skill for the model.
 */
import { failureToast } from '@/lib/failure-toast'
import { useCallback, useMemo } from 'react'
import type { RefObject } from 'react'
import { useCommandsQuery } from '@/queries/useCommandsQuery'
import { useSnippetsQuery } from '@/queries/useSnippetsQuery'
import { renderCommand, renderSnippet } from '@/api/client'
import { restoredPromptText } from '@/lib/goal'
import { useAgentStore } from '@/stores/useAgentStore'
import { useBtwStore } from '@/stores/useBtwStore'
import { useOnboardStore } from '@/stores/useOnboardStore'
import { useToastStore } from '@/stores/useToastStore'
import { useUIStore } from '@/stores/useUIStore'
import { type InputComposerHandle } from '../InputComposer'
import type { SlashCommand, SnippetCommand } from '../InputComposer/commands'
import { filterBaseSlashCommands, attachmentToFile } from './helpers'
import { stopTurn } from './heldMessages'

/** Commands that act on an existing session's history. */
const SESSION_COMMANDS = new Set(['summarize', 'undo', 'undo-messages', 'redo', 'redo-all'])

export interface UseSlashCommandsArgs {
  /** Workspace path, or `null` while no workspace is attached. */
  agentWorkspace: string | null
  inputRef: RefObject<InputComposerHandle | null>
  handleNewSession: () => void
  isAgentWorking?: boolean
  revertedCount?: number
  hasVisibleMessages?: boolean
  hasLiveMessages?: boolean
  /** The workspace is Chat: ``/init`` is not listed there. */
  isChat?: boolean
  /** The session's agent lists a connector: ``/connectors`` is listed. */
  hasConnectors?: boolean
  /** Shows the session's side questions (a bare ``/btw``); defaults to the panel above the composer. */
  onOpenSideQuestions?: (sessionId: string) => void
}

export interface UseSlashCommandsResult {
  slashCommands: SlashCommand[]
  snippetCommands: SnippetCommand[]
  /** Names of the user-defined commands (not skills) ``expandUserCommand`` expands. */
  userCommandNames: Set<string>
  handleSlashCommand: (id: string) => void
  handleSnippetCommand: (id: string) => Promise<string | null>
  /** If *content* starts with a known user-defined command, render server-side
   *  and return the expanded body; otherwise return *content* unchanged. */
  expandUserCommand: (content: string) => Promise<string>
}

export function useSlashCommands({
  agentWorkspace,
  inputRef,
  handleNewSession,
  isAgentWorking = false,
  revertedCount = 0,
  hasVisibleMessages = false,
  hasLiveMessages = false,
  isChat = false,
  hasConnectors = false,
  onOpenSideQuestions,
}: UseSlashCommandsArgs): UseSlashCommandsResult {
  const pushToast = useToastStore((s) => s.push)

  // Slash commands for the input bar (type / to trigger).
  // Built-ins execute immediately on pick; user-defined commands are inserted
  // into the textarea (``keepInputOpen``) so the user can append
  // ``$ARGUMENTS`` before submitting.
  const commandsQ = useCommandsQuery(agentWorkspace)
  const snippetsQ = useSnippetsQuery(agentWorkspace)
  const userCommandNames = useMemo(
    () => new Set<string>((commandsQ.data?.commands ?? []).filter((c) => c.source !== 'skill').map((c) => c.name)),
    [commandsQ.data],
  )
  const baseCommands = useMemo(
    () =>
      filterBaseSlashCommands({
        isAgentWorking,
        revertedCount,
        hasVisibleMessages,
        hasLiveMessages,
        hasWorkspace: Boolean(agentWorkspace),
        isChat,
        hasConnectors,
      }),
    [isAgentWorking, revertedCount, hasVisibleMessages, hasLiveMessages, agentWorkspace, isChat, hasConnectors],
  )

  const slashCommands: SlashCommand[] = useMemo(() => [
    ...baseCommands,
    ...(commandsQ.data?.commands ?? []).filter((c) => !(c.source === 'skill' && c.name === 'onboard')).map((c) => {
      const displayName = c.name.replace('/', ':')
      // The backend lists skills as commands too (`source: 'skill'`).
      const isSkill = c.source === 'skill'
      return {
        id: c.name,
        label: displayName,
        displayName,
        insertText: displayName,
        description: c.description || `Custom command (${c.source})`,
        ...(c.argument_hint ? { argumentHint: c.argument_hint } : {}),
        ...(c.actions?.length ? { actions: c.actions } : {}),
        category: isSkill ? 'skill' : 'command',
        keepInputOpen: true,
      }
    }),
  ], [baseCommands, commandsQ.data?.commands])

  const snippetCommands: SnippetCommand[] = (snippetsQ.data?.snippets ?? []).map((item) => ({
    id: item.name,
    label: item.name.replace('/', ':'),
    description: item.description || `Snippet (${item.source})`,
    category: 'snippet',
  }))

  const handleSnippetCommand = useCallback(async (id: string) => {
    if (!agentWorkspace) return null
    try {
      const res = await renderSnippet(id, agentWorkspace)
      return res.content
    } catch (err) {
      pushToast(failureToast(`Couldn't render #${id.replace('/', ':')}`, err))
      return null
    }
  }, [agentWorkspace, pushToast])

  const handleSlashCommand = useCallback((id: string) => {
    // A new-session draft has no session yet: say so instead of failing.
    if (SESSION_COMMANDS.has(id) && !useAgentStore.getState().sessionId) {
      pushToast({ tone: 'info', title: 'Start a conversation first', description: `/${id} works on a session, and this one starts with your first message.` })
      return
    }
    switch (id) {
      case 'stop':
        void stopTurn(inputRef.current)
        break
      case 'btw': {
        // A bare ``/btw`` reopens the side questions; one with a question is
        // sent from the composer's submit.
        const sessionId = useAgentStore.getState().sessionId
        if (!sessionId) break
        if (onOpenSideQuestions) onOpenSideQuestions(sessionId)
        else useBtwStore.getState().reopen(sessionId)
        break
      }
      case 'model':
        useUIStore.getState().openRunPicker('model')
        break
      case 'think':
        useUIStore.getState().openRunPicker('thinking')
        break
      case 'account':
        useUIStore.getState().openRunPicker('account')
        break
      case 'connectors':
        useUIStore.getState().openPlusMenu('mcp')
        break
      case 'summarize':
        useAgentStore.getState().compactAgent()
        break
      case 'undo':
      case 'undo-messages':
        void useAgentStore.getState().undoAgent({ keepFiles: id === 'undo-messages' }).then(async (response) => {
          const message = response?.message
          if (!message || message.role !== 'user' || message.kind === 'summary') return
          // A goal's own turn gives nothing back.
          const text = restoredPromptText(message.content ?? '', message.extra)
          if (text === null) return
          inputRef.current?.setValue(text)
          const attachments = message.attachments ?? []
          const files = (
            await Promise.all(attachments.map((att) => attachmentToFile(att)))
          ).filter((file): file is File => file !== null)
          inputRef.current?.setFiles(files)
          inputRef.current?.focus()
        })
        break
      case 'redo':
        void useAgentStore.getState().redoAgent().then((response) => {
          if (!response) return
          inputRef.current?.setValue('')
          inputRef.current?.setFiles([])
        })
        break
      case 'redo-all':
        void useAgentStore.getState().redoAllAgent().then((response) => {
          if (!response) return
          inputRef.current?.setValue('')
          inputRef.current?.setFiles([])
        })
        break
      case 'new':
        handleNewSession()
        break
      case 'onboard':
        useOnboardStore.getState().show()
        break
      case 'init':
        // Prompt body lives on the backend so it can be tweaked without a
        // web rebuild and stays the single source of truth.
        if (!agentWorkspace) break
        void renderCommand('init', '', agentWorkspace)
          .then((res) =>
            useAgentStore.getState().sendMessage(res.content, undefined, {
              workspace: agentWorkspace,
            }),
          )
          .catch((err: Error) =>
            pushToast(failureToast("Couldn't start /init", err)),
          )
        break
    }
  }, [handleNewSession, inputRef, agentWorkspace, pushToast, onOpenSideQuestions])

  /** If *content* starts with a known user-defined command, render server-side
   *  and return the expanded body; otherwise return *content* unchanged. */
  const expandUserCommand = useCallback(
    async (content: string): Promise<string> => {
      if (!content.startsWith('/')) return content
      // The command name may include slashes (nested folders), so we
      // greedily match the longest known prefix instead of splitting on
      // the first space. Tokens are separated by whitespace.
      const rest = content.slice(1)
      // Try progressively shorter prefixes — start with the full first
      // line, peel back to the longest known command name.
      const firstLine = rest.split('\n', 1)[0]
      const tokens = firstLine.split(' ')
      for (let n = tokens.length; n > 0; n--) {
        const candidate = tokens.slice(0, n).join(' ').trim()
        const commandName = candidate.replace(':', '/')
        if (userCommandNames.has(commandName)) {
          const argsHead = tokens.slice(n).join(' ')
          const restOfMessage = rest.slice(firstLine.length)
          const args = (argsHead + restOfMessage).trim()
          try {
            const res = await renderCommand(commandName, args, agentWorkspace)
            return res.content
          } catch (err) {
            pushToast(failureToast(`Couldn't render /${candidate}`, err))
            return content
          }
        }
      }
      return content
    },
    [userCommandNames, agentWorkspace, pushToast],
  )

  return {
    slashCommands,
    snippetCommands,
    userCommandNames,
    handleSlashCommand,
    handleSnippetCommand,
    expandUserCommand,
  }
}
