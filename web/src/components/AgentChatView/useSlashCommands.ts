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
 *     A skill that declares a form opens it (``useSkillFormStore``) on pick
 *     or as a bare ``/name``; Cancel puts ``/name`` back in the box.
 *     ``onboard`` only opens the form (``useOnboardStore``); the form sends
 *     ``/onboard`` plus the answers as typed, and the server loads the skill
 *     of that name. The backend lists that skill as a command too: the menu
 *     keeps its own row and drops the skill's.
 *   - Sending ``/name args`` as typed: the server runs the user's command
 *     file or skill of that name. Command files are listed as skills, one
 *     kind of prompt the user runs by name. A server without
 *     ``chat.command_files`` (older) gets a command file expanded here first
 *     (``expandUserCommand``), as it expected.
 */
import { failureToast } from '@/lib/failure-toast'
import { useCallback, useMemo } from 'react'
import type { RefObject } from 'react'
import { useCommandsQuery } from '@/queries/useCommandsQuery'
import { CAPABILITY, useServerCapability } from '@/queries/useHealthQuery'
import { useSnippetsQuery } from '@/queries/useSnippetsQuery'
import { renderCommand, renderSnippet } from '@/api/client'
import { restoredPromptText } from '@/lib/goal'
import { useAgentStore } from '@/stores/useAgentStore'
import { useBtwStore } from '@/stores/useBtwStore'
import { useOnboardStore } from '@/stores/useOnboardStore'
import { useSkillFormStore } from '@/stores/useSkillFormStore'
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
  /** Command files ``expandUserCommand`` expands: none on a server that runs them itself. */
  userCommandNames: Set<string>
  handleSlashCommand: (id: string) => void
  /** Opens the form a bare ``/name`` asks for, and says whether it did. */
  openFormFor: (content: string) => boolean
  handleSnippetCommand: (id: string) => Promise<string | null>
  /** *content* with a command file expanded, for an older server; unchanged otherwise. */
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
  // Built-ins execute immediately on pick; skills (command files included)
  // are inserted into the textarea (``keepInputOpen``) so the user can type
  // their arguments before submitting.
  const commandsQ = useCommandsQuery(agentWorkspace)
  const snippetsQ = useSnippetsQuery(agentWorkspace)
  const serverRunsCommandFiles = useServerCapability(CAPABILITY.commandFiles)
  const userCommandNames = useMemo(
    () => new Set<string>(serverRunsCommandFiles ? [] : (commandsQ.data?.commands ?? []).filter((c) => c.source !== 'skill').map((c) => c.name)),
    [commandsQ.data, serverRunsCommandFiles],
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
      return {
        id: c.name,
        label: displayName,
        displayName,
        insertText: displayName,
        description: c.description,
        ...(c.argument_hint ? { argumentHint: c.argument_hint } : {}),
        ...(c.actions?.length ? { actions: c.actions } : {}),
        category: 'skill',
        // A skill with a form opens it on pick (``handleSlashCommand``).
        keepInputOpen: !c.form,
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

  const formSkills = useMemo(() => (commandsQ.data?.commands ?? []).filter((c) => c.form), [commandsQ.data?.commands])

  /** Opens skill ``name``'s form from the box; Cancel puts ``/name`` back (the dialog hands focus back to the box). */
  const openForm = useCallback((name: string): boolean => {
    const skill = formSkills.find((c) => c.name === name)
    if (!skill?.form) return false
    useSkillFormStore.getState().show({
      name: skill.name,
      description: skill.description,
      form: skill.form,
      onCancel: () => inputRef.current?.setValue(`/${skill.name.replace('/', ':')}`),
    })
    return true
  }, [formSkills, inputRef])

  /** A bare ``/name`` sent opens that skill's form; ``/name text`` sends as typed (``false``). */
  const openFormFor = useCallback((content: string): boolean => {
    const typed = content.trim()
    return /^\/\S+$/.test(typed) && openForm(typed.slice(1).replace(':', '/'))
  }, [openForm])

  const handleSlashCommand = useCallback((id: string) => {
    // A new-session draft has no session yet: say so instead of failing.
    if (SESSION_COMMANDS.has(id) && !useAgentStore.getState().sessionId) {
      pushToast({ tone: 'info', title: 'Start a conversation first', description: `/${id} works on a session, and this one starts with your first message.` })
      return
    }
    if (openForm(id)) return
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
  }, [handleNewSession, inputRef, agentWorkspace, pushToast, onOpenSideQuestions, openForm])

  /** On a server without ``chat.command_files``: if *content* starts with a
   *  command file's name, render it there and return the expanded body;
   *  otherwise (and always on a current server) *content* unchanged. */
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
    openFormFor,
    handleSnippetCommand,
    expandUserCommand,
  }
}
