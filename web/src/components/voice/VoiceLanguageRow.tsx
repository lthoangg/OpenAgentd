/** One language: its download, Add when its file is here already, and once added, Remove. */
import { Trash2, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { TEXT } from '@/components/ui/panel-tokens'
import { cn } from '@/lib/utils'
import { downloadBytes, modelState, readyLanguages, useVoiceStore } from '@/stores/useVoiceStore'
import { formatBytes } from '@/utils/format'
import type { VoiceLanguage } from '@/utils/voice/models'

export function VoiceLanguageRow({ language, removable = false, className }: { language: VoiceLanguage; removable?: boolean; className?: string }) {
  const voice = useVoiceStore()
  const model = modelState(voice.voiceModels, language.model)
  const added = readyLanguages(voice).includes(language)
  const total = downloadBytes(voice.voiceModels, language)
  const { name } = language

  return (
    <div className={cn('flex min-w-0 items-center gap-3', className)}>
      <div className="min-w-0 flex-1">
        <p className={TEXT.label}>{name}</p>
        {model.kind === 'downloading' ? (
          <>
            <p className={cn(TEXT.hint, 'tabular-nums')}>{formatBytes(model.received)} of {formatBytes(total)}</p>
            <div
              role="progressbar"
              aria-label={`Downloading ${name}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.floor((model.received / total) * 100)}
              className="mt-1.5 h-1 overflow-hidden rounded-full bg-(--bg-key)"
            >
              <div className="h-full origin-left bg-(--color-accent)" style={{ transform: `scaleX(${Math.min(1, model.received / total)})` }} />
            </div>
          </>
        ) : model.kind === 'failed' ? (
          <p role="alert" className="text-meta leading-relaxed text-(--color-error)">{model.message}</p>
        ) : (
          <p className={TEXT.hint}>{model.kind === 'ready' ? (added ? formatBytes(language.model.bytes) : 'Comes with a language already here') : formatBytes(total)}</p>
        )}
      </div>
      {model.kind === 'downloading' ? (
        <IconButton label={`Cancel the ${name} download`} onClick={() => voice.cancelDownload(language)}><X aria-hidden="true" /></IconButton>
      ) : added ? (
        removable
          ? <IconButton label={`Remove ${name}`} onClick={() => { void voice.remove(language) }}><Trash2 aria-hidden="true" /></IconButton>
          : <span className={cn(TEXT.hint, 'shrink-0')}>Ready</span>
      ) : (
        <Button type="button" size="sm" variant="secondary" aria-label={`${model.kind === 'ready' ? 'Add' : 'Download'} ${name}`} onClick={() => { void voice.add(language) }}>
          {model.kind === 'ready' ? 'Add' : model.kind === 'failed' ? 'Retry' : 'Download'}
        </Button>
      )}
    </div>
  )
}
