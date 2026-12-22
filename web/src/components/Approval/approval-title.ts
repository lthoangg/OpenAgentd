import type { ApprovalCard } from '@/stores/useApprovalStore'

/** "Allow shell command?", "Allow gmail / send_email?", "Allow patch?" */
export function approvalTitle(card: Pick<ApprovalCard, 'tool' | 'subject'>): string {
  if (card.tool === 'shell') return 'Allow shell command?'
  if (card.tool === 'mcp' && card.subject.includes(' / ')) return `Allow ${card.subject}?`
  return `Allow ${card.tool}?`
}
