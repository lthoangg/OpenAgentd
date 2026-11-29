import { FileText } from 'lucide-react'
import { EmptyState } from '@/components/ui/empty-state'

export function DeletedFilePreview() {
  return (
    <EmptyState
      icon={FileText}
      title="File deleted from workspace"
      body="Open Changes to review the removed contents."
    />
  )
}
