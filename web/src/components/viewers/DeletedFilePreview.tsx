import { EmptyState } from '@/components/ui/empty-state'

export function DeletedFilePreview() {
  return (
    <EmptyState
      title="File deleted"
      body="Its old contents are in Changes."
    />
  )
}
