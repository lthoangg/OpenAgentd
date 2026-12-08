import { FileText, FileType, File as FileIcon } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { RemoveBadge } from '@/components/ui/remove-badge'
import { openExternalUrl } from '@/lib/open-external'

interface FileCardProps {
  name?: string
  mediaType?: string
  url?: string
  onRemove?: () => void
  /** If true, show a remove button (for pending attachments) */
  removable?: boolean
  /** If true, clicking opens the file in a new tab (for persisted files) */
  clickable?: boolean
}

function getFileIcon(mediaType?: string) {
  if (!mediaType) return <FileIcon size={16} />

  if (mediaType.includes('pdf')) {
    return <FileType size={16} />
  }
  if (mediaType.includes('word') || mediaType.includes('document')) {
    return <FileType size={16} />
  }
  if (mediaType.includes('text')) {
    return <FileText size={16} />
  }

  return <FileIcon size={16} />
}

export function FileCard({
  name = 'File',
  mediaType,
  url,
  onRemove,
  removable,
  clickable,
}: FileCardProps) {
  // Truncate long filenames to ~20 chars
  const displayName = name.length > 20 ? `${name.substring(0, 17)}…` : name

  const handleClick = () => {
    if (clickable && url) {
      // window.open silently no-ops in Tauri webviews; openExternalUrl uses
      // the system opener there and falls back to window.open in browsers.
      void openExternalUrl(url)
    }
  }

  return (
    <div className="group relative inline-block">
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              onClick={handleClick}
              disabled={!clickable}
              className={`flex items-center gap-2 rounded-control border border-(--color-border-subtle) bg-(--bg-card) px-2.5 py-1.5 text-xs text-(--color-text) transition-colors ${
                clickable ? 'cursor-pointer hover:border-(--color-border-strong) hover:bg-(--color-fill-hover)' : ''
              }`}
            >
              <span className="flex-shrink-0 text-(--color-text-muted)">
                {getFileIcon(mediaType)}
              </span>
              <span className="flex-shrink-0">{displayName}</span>
            </button>
          }
        />
        <TooltipContent>{name}</TooltipContent>
      </Tooltip>

      {removable && onRemove && <RemoveBadge label="Remove file" onRemove={onRemove} />}
    </div>
  )
}
