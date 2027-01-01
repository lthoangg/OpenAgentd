/**
 * Per-tool header / args customisation.
 *
 * Most tools already have clear, short args that look fine as
 * pretty-printed JSON — adding config for them would be complexity with
 * no UX gain.  Only tools where the default JSON display is actively
 * unhelpful get customised here.
 *
 * The file mixes a component (``Arg``, kept private) with the
 * ``getToolDisplay`` registry; React Fast Refresh's "components-only"
 * rule is disabled because the component is colocated with the data it
 * decorates.
 */


import type { ReactNode } from 'react'
import type { ToolDisplay } from './types'
import { patchFiles } from './diffUtils'
import { pathBasename } from '@/utils/workspace'
import { parsePartialJSON } from './displayText'
import { scriptSource } from './scriptTrace'
import {
  str,
  trunc,
  cutFull,
  mcpArguments,
  shortUrl,
  patchPaths,
  formatSchedule,
  planDisplay,
  previewPageActionLabel,
  webHalf,
} from './displayArgs'

/**
 * Keep argument values in headers easy to restyle consistently.
 */
function Arg({ children }: { children: ReactNode }) {
  return <span>{children}</span>
}

const HIDE_ARGS_TOOLS = new Set([
  'read',
  'web_search',
  'web_fetch',
  'skill',
])

/** ``team`` actions that change the sidebar's workspaces, as the header words them. */
const TEAM_WORKSPACE_VERBS: Partial<Record<string, string>> = {
  add_workspace: 'add workspace',
  hide_workspace: 'hide workspace',
  relocate_workspace: 'relocate',
}

/**
 * The row's target after the tool name. Worded to read the same while the
 * call runs and after it finishes (`list`, `add "Add tests"`, a path, a
 * command): the result summary, not the header, says how it went.
 */
export function getToolDisplay(name: string, args: string | undefined): ToolDisplay {
  if (!args) {
    return { header: null, headerTitle: null, formattedArgs: null }
  }

  let parsed: Record<string, unknown>
  let isComplete = false
  try {
    parsed = JSON.parse(args)
    isComplete = true
  } catch {
    parsed = parsePartialJSON(args)
  }

  // `web` is drawn as the half it runs; old web_search and web_fetch rows as themselves.
  const shown = name === 'web' ? webHalf(args) : name
  const resultDisplay = name === 'plan' ? planDisplay(parsed) : getToolDisplayInternal(shown, parsed)
  // A streaming plan reads better as its partial Markdown than as raw JSON.
  if (!isComplete && name !== 'plan') {
    const shouldHideArgs = HIDE_ARGS_TOOLS.has(shown)
    return {
      ...resultDisplay,
      formattedArgs: shouldHideArgs ? null : args,
    }
  }
  return resultDisplay
}

function getToolDisplayInternal(name: string, parsed: Record<string, unknown>): ToolDisplay {
  // ── script: its description, or the saved script it runs; the open row
  //    shows the code (ScriptView) ───
  if (name === 'script') {
    const title = str(parsed, 'description') ?? scriptSource(parsed)?.label ?? (parsed.list ? 'list saved scripts' : null)
    return {
      header: title ? <Arg>{trunc(title, 80)}</Arg> : null,
      headerTitle: title,
      formattedArgs: typeof parsed.code === 'string' ? parsed.code : null,
    }
  }

  // ── preview: the page it opens, the console it reads, or the page action ──
  if (name === 'preview') {
    const action = str(parsed, 'action')
    if (action === 'logs') {
      const label = str(parsed, 'level') === 'error' ? 'Console errors' : 'Console'
      return { header: <Arg>{label}</Arg>, headerTitle: label, formattedArgs: null }
    }
    const page = action ? previewPageActionLabel(action, parsed) : null
    if (page) return { header: <Arg>{page}</Arg>, headerTitle: page, formattedArgs: null }
    const url = str(parsed, 'url')
    const label = url ? shortUrl(url) : str(parsed, 'path')
    return { header: label ? <Arg>{label}</Arg> : null, headerTitle: label, formattedArgs: null }
  }

  // ── shell: the agent's description is the target, the command its
  //    bash block; without a description, the command ───
  if (name === 'shell') {
    const description = str(parsed, 'description')
    const command = str(parsed, 'command')
    // `stop` alone ends background command N. A call with a command or a
    // description is a run: some models send `stop` beside them.
    const stop = typeof parsed.stop === 'number' ? parsed.stop : null
    if (stop !== null && !command && !description) {
      const label = `Stop command ${stop}`
      return { header: <Arg>{label}</Arg>, headerTitle: label, formattedArgs: null }
    }
    const oneLine = command ? command.replace(/\s*\n\s*/g, ' ') : null
    return {
      header: description ? <Arg>{description}</Arg> : oneLine ? <Arg>{trunc(oneLine, 80)}</Arg> : null,
      headerTitle: description ?? oneLine,
      // The details show the command whole once known: a described call's
      // live event carries only the description, history has the command.
      formattedArgs: command,
      language: 'bash',
    }
  }

  // ── web search (`web` with a query, or an old web_search call): the query ──
  if (name === 'web_search') {
    const query = str(parsed, 'query')
    const truncated = query ? trunc(query) : null
    return {
      header: truncated ? <Arg>"{truncated}"</Arg> : null,
      headerTitle: truncated ? `"${truncated}"` : null,
      fullTarget: cutFull(query),
      formattedArgs: null,
    }
  }

  // ── web fetch (`web` with a url, or an old web_fetch call): domain + path ──
  if (name === 'web_fetch') {
    const url = str(parsed, 'url')
    const label = url ? shortUrl(url) : null
    return {
      header: label ? <Arg>{trunc(label)}</Arg> : null,
      headerTitle: label,
      // A long location is cut in the row; the open row shows the URL
      // whole, as fetched (scheme and ``www`` included), for Copy.
      fullTarget: cutFull(label) ? url : null,
      formattedArgs: null,
    }
  }

  // ── skill: conversational header, result body shown on expand ──
  if (name === 'skill') {
    const skillName = str(parsed, 'skill_name')
    return {
      header: skillName ? <Arg>{skillName}</Arg> : null,
      headerTitle: skillName ? skillName : null,
      formattedArgs: null,
    }
  }

  // ── schedule: action summary in header, prompt/schedule as args ───
  if (name === 'schedule') {
    const action = str(parsed, 'action')
    const taskName = str(parsed, 'name')
    const taskId = str(parsed, 'task_id')
    if (action === 'list') {
      return { header: <Arg>list</Arg>, headerTitle: 'list', formattedArgs: null }
    }
    if (action === 'create') {
      const truncated = taskName ? trunc(taskName) : null
      return {
        header: <Arg>{truncated ? `create ${truncated}` : 'create'}</Arg>,
        headerTitle: truncated ? `create ${truncated}` : 'create',
        formattedArgs: formatSchedule(parsed),
      }
    }
    if (action === 'pause' || action === 'resume' || action === 'delete' || action === 'trigger') {
      return {
        header: <Arg>{taskId ? `${action} ${taskId}` : action}</Arg>,
        headerTitle: taskId ? `${action} ${taskId}` : action,
        formattedArgs: null,
      }
    }
    return { header: action ? <Arg>{action}</Arg> : null, headerTitle: action, formattedArgs: null }
  }

  // ── read: file name in header, custom result renderer shows content ──
  if (name === 'read') {
    const path = str(parsed, 'path')
    const fileName = path ? pathBasename(path) : null
    return {
      header: fileName ? <Arg>{fileName}</Arg> : 'file',
      fileName,
      headerTitle: path ?? 'file',
      formattedArgs: null,
      suppressResult: true,
    }
  }

  // ── patch: touched file names in header, full envelope as args ─────
  if (name === 'patch') {
    const patchText = str(parsed, 'patch_text')
    // History sends a patch short: its files, without the envelope.
    const paths = patchText
      ? patchPaths(patchText)
      : [...new Set(patchFiles(JSON.stringify(parsed)).flatMap((file) => (file.moveTo ? [file.path, file.moveTo] : [file.path])))]
    const names = [...new Set(paths.map(pathBasename))]
    const summary = names.length > 0 ? trunc(names.join(', ')) : null
    return {
      header: summary ? <Arg>{summary}</Arg> : 'patch',
      fileName: names.length === 1 ? names[0] : null,
      headerTitle: summary ?? 'patch',
      formattedArgs: patchText,
    }
  }

  // ── memory: what it does to which page; the open row is `MemoryView` ──
  if (name === 'memory') {
    const action = str(parsed, 'action') ?? 'save'
    const page = str(parsed, 'page')
    return {
      header: <>{action}{page && <> <Arg>{page}</Arg></>}</>,
      headerTitle: page ? `${action} ${page}` : action,
      formattedArgs: null,
    }
  }

  // ── team: hand work to a copy of this agent, which may run in another workspace ──
  // A send without a ``target`` starts a copy of the sender (``fork``: with
  // a copy of its conversation); with one it messages that agent.
  if (name === 'team') {
    const action = str(parsed, 'action') || 'send'
    const target = str(parsed, 'target')
    const message = str(parsed, 'message')
    const workspace = str(parsed, 'workspace')
    const workspaceLabel = workspace ? trunc(pathBasename(workspace) || workspace) : null
    // Sidebar changes the user confirms: the workspace, and for a relocate
    // the folder it moves to.
    const workspaceVerb = TEAM_WORKSPACE_VERBS[action]
    if (workspaceVerb) {
      const folder = str(parsed, 'folder')
      const folderLabel = folder ? trunc(pathBasename(folder) || folder) : null
      const header = (
        <>
          {workspaceVerb}
          {workspaceLabel && <> <Arg>{workspaceLabel}</Arg></>}
          {folderLabel && <> → <Arg>{folderLabel}</Arg></>}
        </>
      )
      const headerTitle = [workspaceVerb, workspaceLabel, folderLabel && `→ ${folderLabel}`].filter(Boolean).join(' ')
      const paths = Object.fromEntries(Object.entries({ workspace, folder }).filter(([, v]) => v))
      return { header, headerTitle, formattedArgs: Object.keys(paths).length > 0 ? JSON.stringify(paths, null, 2) : null }
    }
    const worktree = str(parsed, 'worktree')
    const checkout = worktree ? (worktree.toLowerCase() === 'main' ? 'main workspace' : `worktree ${trunc(worktree)}`) : null
    const where = [workspaceLabel && `in ${workspaceLabel}`, checkout].filter(Boolean).join(' · ')
    const quiet = parsed.reply === false || parsed.reply === 'false' ? 'no reply' : null
    const starting = action === 'send' && !target
    const forked = parsed.fork === true || parsed.fork === 'true'
    const subject = action === 'list' || action === 'set_groups' || starting ? null : target
    const verb = starting ? (forked ? 'start fork' : 'start copy') : action
    const tail = [where, action === 'send' ? quiet : null].filter(Boolean).join(' · ')
    const title = [subject ? `${verb} ${subject}` : verb, tail].filter(Boolean).join(' · ')
    const header = (
      <>
        {verb}
        {subject && <> <Arg>{subject}</Arg></>}
        {tail && ` · ${tail}`}
      </>
    )
    let formattedArgs: string | null = null
    if (action === 'send' || action === 'interrupt') formattedArgs = message
    else if (action === 'set_groups') {
      const groups: Record<string, unknown> = {}
      for (const key of ['join', 'leave', 'brief']) if (parsed[key] !== undefined) groups[key] = parsed[key]
      formattedArgs = Object.keys(groups).length > 0 ? JSON.stringify(groups, null, 2) : null
    }
    return { header, headerTitle: title, formattedArgs }
  }

  // ── mcp: one tool for every MCP server — search, or call server · tool ──
  if (name === 'mcp') {
    const server = str(parsed, 'server')
    if (str(parsed, 'action') === 'search') {
      const query = str(parsed, 'query')
      const q = query ? trunc(query) : null
      const title = q ? `Search MCP tools "${q}"${server ? ` in ${server}` : ''}` : server ? `List ${server} tools` : 'List MCP tools'
      const header = q
        ? <>Search MCP tools <Arg>"{q}"</Arg>{server ? <> in <Arg>{server}</Arg></> : null}</>
        : server ? <>List <Arg>{server}</Arg> tools</> : 'List MCP tools'
      return { header, headerTitle: title, formattedArgs: null }
    }
    const tool = str(parsed, 'tool')
    const label = server && tool ? `${server} · ${tool}` : tool ?? server
    return {
      header: label ? <Arg>{label}</Arg> : null,
      headerTitle: label,
      formattedArgs: mcpArguments(parsed.arguments),
    }
  }

  // ── Default: tool name as header, pretty-printed JSON as args ──────
  // Hide args entirely if the object is empty.
  if (Object.keys(parsed).length === 0) {
    return { header: null, headerTitle: null, formattedArgs: null }
  }
  return { header: null, headerTitle: null, formattedArgs: JSON.stringify(parsed, null, 2) }
}
