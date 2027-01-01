/**
 * What an approval card shows of the call: everything it would send, so
 * nothing is allowed unread. The title names the tool; the block under it is
 * the command or the files; each remaining argument is a row.
 */
import type { ApprovalCard } from '@/stores/useApprovalStore'

type Shown = Pick<ApprovalCard, 'tool' | 'subject' | 'arguments'>

export interface ApprovalRow {
  name: string
  text: string
  /** A number, a list, an object: shown as code. Words are shown as words. */
  code: boolean
}

export interface ApprovalContent {
  title: string
  /** The command or the file changes; null when the title or a row already says it. */
  subject: string | null
  rows: ApprovalRow[]
  /** What the model says the command is for. Its claim, so it is not shown beside the command. */
  description: string | null
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function rowsOf(args: Record<string, unknown>, skip: string[]): ApprovalRow[] {
  return Object.entries(args).filter(([name]) => !skip.includes(name)).map(([name, value]) => (
    typeof value === 'string' ? { name, text: value, code: false } : { name, text: JSON.stringify(value, null, 2), code: true }
  ))
}

/** "Allow shell command?", "Allow gmail / send_email?", "Allow patch?" */
export function approvalTitle({ tool, subject }: Pick<ApprovalCard, 'tool' | 'subject'>): string {
  if (tool === 'shell') return 'Allow shell command?'
  if (tool === 'mcp' && subject.includes(' / ')) return `Allow ${subject}?`
  return `Allow ${tool}?`
}

export function approvalContent(card: Shown): ApprovalContent {
  const title = approvalTitle(card)
  const args = isRecord(card.arguments) ? card.arguments : {}
  if (card.tool === 'shell') {
    const description = typeof args.description === 'string' && args.description.trim() ? args.description : null
    return { title, subject: card.subject, rows: rowsOf(args, ['command', 'description']), description }
  }
  if (card.tool === 'mcp' && title.includes(card.subject)) {
    // The server and the tool are the title; what goes to them is the rest.
    const sent = isRecord(args.arguments) ? rowsOf(args.arguments, []) : args.arguments === undefined ? [] : rowsOf({ arguments: args.arguments }, [])
    return { title, subject: null, rows: [...sent, ...rowsOf(args, [...(args.action === 'call' ? ['action'] : []), 'server', 'tool', 'arguments'])], description: null }
  }
  if (card.tool === 'patch' && typeof args.patch_text === 'string') {
    return { title, subject: card.subject, rows: [{ name: 'patch', text: args.patch_text, code: true }, ...rowsOf(args, ['patch_text'])], description: null }
  }
  const rows = rowsOf(args, [])
  const said = card.subject === card.tool || rows.some((row) => row.text.trim() === card.subject)
  return { title, subject: said ? null : card.subject, rows, description: null }
}
