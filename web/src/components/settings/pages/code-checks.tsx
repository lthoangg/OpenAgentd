/**
 * Settings → Tools → Code checks: the switch for language servers
 * (`appv3_tools::lsp`), then one row per language the app checks: its file
 * types, the servers an edit would start, where they come from, and whether
 * they run now, are ready, or are missing (with the platform's usual install
 * command). The server reads the rows when the page opens; nothing polls.
 * Hidden for a server that predates the switch.
 */
import { PanelSection } from '@/components/ui/panel-section'
import { PanelRow } from '@/components/ui/panel-row'
import { Switch } from '@/components/ui/switch'
import { TEXT } from '@/components/ui/panel-tokens'
import { InlineCode } from '@/components/ui/inline-code'
import { CopyButton } from '@/components/ui/copy-button'
import type { LspLanguage, LspServerSource } from '@/api/client/settings'
import { useLspSettingsQuery, useUpdateLspSettingsMutation } from '@/queries/useLspSettingsQuery'
import { cn } from '@/lib/utils'
import { plural } from '@/lib/plural'
import { failureToast } from '@/lib/failure-toast'
import { useToastStore } from '@/stores/useToastStore'

const SOURCE: Record<Exclude<LspServerSource, 'missing'>, string> = {
  bundled: 'Bundled with OpenAgentd',
  managed: 'Downloaded by OpenAgentd',
  path: 'Found on this computer',
  settings: 'Set in settings.yaml',
}

type RowStatus = 'running' | 'ready' | 'missing' | 'off'

const DOT: Record<RowStatus, string> = {
  running: 'bg-(--accent-green-text)',
  ready: 'border border-(--color-text-muted)',
  missing: 'border border-dashed border-(--color-text-subtle)',
  off: 'border border-(--color-text-subtle)',
}

function rowStatus(lang: LspLanguage, enabled: boolean): RowStatus {
  if (!enabled) return 'off'
  if (lang.running > 0) return 'running'
  return lang.servers.every((s) => s.source === 'missing') ? 'missing' : 'ready'
}

function statusWord(status: RowStatus, running: number): string {
  if (status === 'running') return `Running · ${plural(running, 'folder')}`
  return { ready: 'Ready', missing: 'Not found', off: 'Off' }[status]
}

/** Where the servers come from, in words; the managed TypeScript server uses the workspace's own TypeScript when it has one. */
function sourceWords(lang: LspLanguage): string {
  const found = lang.servers.filter((s) => s.source !== 'missing')
  const words = (source: Exclude<LspServerSource, 'missing'>) =>
    lang.id === 'typescript' && source === 'managed' ? "Uses the workspace's TypeScript, or one OpenAgentd downloads" : SOURCE[source]
  const sources = [...new Set(found.map((s) => s.source as Exclude<LspServerSource, 'missing'>))]
  if (sources.length === 1) return words(sources[0]!)
  return found.map((s) => `${s.name}: ${words(s.source as Exclude<LspServerSource, 'missing'>)}`).join(' · ')
}

function MissingLine({ lang, downloads }: { lang: LspLanguage; downloads: boolean }) {
  const commands = lang.servers.flatMap((s) => (s.install ? [s.install] : []))
  const offersDownload = lang.id === 'typescript' && downloads
  const lead = offersDownload ? 'Not installed. OpenAgentd offers to download it when the agent edits one' : 'Not installed.'
  if (commands.length === 0) return <p className={cn('mt-0.5', TEXT.hint)}>{lead}</p>
  return (
    <div className={cn('mt-0.5', TEXT.hint)}>
      {lead}
      {offersDownload ? ', or install it with' : ` Install ${lang.servers.length > 1 ? 'them' : 'it'} with`}
      {commands.map((command) => (
        <span key={command} className="ml-1 inline-flex max-w-full items-center gap-1 align-middle">
          <InlineCode>{command}</InlineCode>
          <CopyButton label="Copy install command" text={command} />
        </span>
      ))}
    </div>
  )
}

function LanguageRow({ lang, enabled, downloads }: { lang: LspLanguage; enabled: boolean; downloads: boolean }) {
  const status = rowStatus(lang, enabled)
  const missing = lang.servers.every((s) => s.source === 'missing')
  return (
    // Phone: the language and its status share the top line, the servers
    // run the full width under them. From md up: three columns.
    <div
      role="listitem"
      data-language={lang.id}
      data-status={status}
      className={cn(
        'grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 px-3 py-2.5 md:grid-cols-[10rem_minmax(0,1fr)_auto] md:px-4 md:py-3',
        !enabled && 'opacity-60',
      )}
    >
      <div className="min-w-0">
        <p className={TEXT.label}>{lang.name}</p>
        <p className={TEXT.hint}>{lang.extensions.join(' ')}</p>
      </div>
      <div className="col-span-2 min-w-0 md:col-span-1 md:col-start-2 md:row-start-1">
        <p className={cn('font-mono text-code', 'text-(--color-text-2)')}>
          {lang.servers.map((s, i) => (
            <span key={s.name}>
              {i > 0 && <span className="text-(--color-text-subtle)"> · </span>}
              <code>{s.name}</code>
            </span>
          ))}
        </p>
        {missing ? <MissingLine lang={lang} downloads={downloads} /> : <p className={cn('mt-0.5', TEXT.hint)}>{sourceWords(lang)}</p>}
      </div>
      <p
        className={cn(
          'col-start-2 row-start-1 flex items-center gap-1.5 self-start pt-0.5 text-meta whitespace-nowrap md:col-start-3',
          status === 'running' ? 'text-(--color-text-2)' : status === 'missing' ? 'text-(--color-text-subtle)' : 'text-(--color-text-muted)',
        )}
      >
        <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', DOT[status])} />
        {statusWord(status, lang.running)}
      </p>
    </div>
  )
}

export function CodeChecksSection() {
  const query = useLspSettingsQuery()
  const update = useUpdateLspSettingsMutation()
  const data = query.data
  const enabled = data?.enabled
  if (typeof enabled !== 'boolean') return null
  const languages = data?.languages ?? []
  return (
    <PanelSection title="Code checks" flush>
      <PanelRow
        label="Check code after edits"
        htmlFor="code-checks"
        description="After the agent edits a file, the language server for it reports errors and the agent sees them. A server starts when an edit needs it and stops when idle."
      >
        <Switch
          id="code-checks"
          checked={enabled}
          disabled={update.isPending}
          onCheckedChange={(checked) => update.mutate({ enabled: checked }, {
            onError: (cause) => useToastStore.getState().push(failureToast("Couldn't save the code checks setting", cause)),
          })}
        />
      </PanelRow>
      {languages.length > 0 && (
        // One child of the section's divided body, so the closing line has no hairline of its own.
        <div>
          <div role="list" aria-label="Languages checked" className="divide-y divide-(--color-border-subtle)">
            {languages.map((lang) => (
              <LanguageRow key={lang.id} lang={lang} enabled={enabled} downloads={data?.downloads_enabled ?? false} />
            ))}
          </div>
          <p className={cn('px-3 pb-2.5 md:px-4', TEXT.subtle)}>Other languages are not checked.</p>
        </div>
      )}
    </PanelSection>
  )
}
