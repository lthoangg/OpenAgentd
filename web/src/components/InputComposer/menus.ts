import { rankFileRefs, type FileRef } from './mentions'
import type { SlashCommand, SnippetCommand } from './commands'

export function filterSlashCommands(
  slashCommands: SlashCommand[],
  slashFilter: string | null,
): SlashCommand[] {
  if (slashFilter === null || slashCommands.length === 0) return []
  if (slashFilter === '') return slashCommands

  const matchedIds = new Set(
    slashCommands
      .filter(
        (cmd) =>
          !cmd.isSeparator &&
          (cmd.id.toLowerCase().includes(slashFilter) ||
            cmd.label.toLowerCase().includes(slashFilter) ||
            (cmd.displayName ?? '').toLowerCase().includes(slashFilter) ||
            (cmd.aliases ?? []).some((alias) => alias.includes(slashFilter))),
      )
      .map((cmd) => cmd.id),
  )
  if (matchedIds.size === 0) return []

  const result: SlashCommand[] = []
  let pendingSeparator: SlashCommand | null = null
  for (const cmd of slashCommands) {
    if (cmd.isSeparator) {
      pendingSeparator = cmd
      continue
    }
    if (matchedIds.has(cmd.id)) {
      if (pendingSeparator) {
        result.push(pendingSeparator)
        pendingSeparator = null
      }
      result.push(cmd)
    }
  }
  return result
}

/**
 * A skill's actions as rows of the action list: each fills in
 * ``/<skill> <action> ``, under a header row per group.
 */
export function actionRows(skill: SlashCommand): SlashCommand[] {
  const name = skill.insertText ?? skill.displayName ?? skill.id
  const rows: SlashCommand[] = []
  let group: string | undefined
  for (const action of skill.actions ?? []) {
    if (action.group && action.group !== group) rows.push({ id: `group:${action.group}`, label: action.group, description: '', isSeparator: true })
    group = action.group
    rows.push({
      id: action.name,
      label: action.name,
      displayName: action.name,
      insertText: `${name} ${action.name}`,
      description: action.description,
      ...(action.args ? { argumentHint: action.args } : {}),
      keepInputOpen: true,
    })
  }
  return rows
}

export function filterSnippetCommands(
  snippetCommands: SnippetCommand[],
  snippetRange: { start: number; end: number; query: string } | null,
): SnippetCommand[] {
  if (!snippetRange || snippetCommands.length === 0) return []
  return snippetCommands.filter((cmd) => {
    if (snippetRange.query === '') return true
    return (
      cmd.id.toLowerCase().includes(snippetRange.query) ||
      cmd.label.toLowerCase().includes(snippetRange.query)
    )
  })
}

const MENTION_MAX_RESULTS = 20

export function filterMentions(
  fileRefs: FileRef[],
  mentionRange: { start: number; end: number; query: string } | null,
): FileRef[] {
  if (!mentionRange || fileRefs.length === 0) return []
  return rankFileRefs(fileRefs, mentionRange.query, MENTION_MAX_RESULTS)
}
