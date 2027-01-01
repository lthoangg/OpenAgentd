/**
 * EditorSubHeader — the sticky header of the skill, connector and agent editors.
 *
 * It reads as every other Settings page does, in the same page column:
 *
 *   ‹ Skills
 *   <name>                                             [Form/Source]
 *   <path>
 *
 * Back is the pages' own "‹ {parent}" (quiet, small), and the name is the
 * page's one `h1` at the page-title step. There is no Save here: an editor
 * saves with the same `SaveBar` as every other Settings page, under its form.
 * This header keeps the unsaved-changes guard, the save/validation error,
 * and the Form/Source toggle (optional; the skill editor, which has only a
 * source mode, hides it by passing ``mode={undefined}``).
 */
import { ChevronLeft } from 'lucide-react'
import type { ReactNode } from 'react'

import { MiddleCut } from '@/components/ui/text/middle-cut'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { pageLabel } from '@/components/settings/sections'
import { PAGE_BODY, TEXT } from '@/components/settings/tokens'
import { useUnsavedSettings } from '@/hooks/useUnsavedSettings'
import { cn } from '@/lib/utils'

/** The list each kind of editor goes back to. */
const LIST = { skill: 'skills', mcp: 'connectors' } as const

interface EditorSubHeaderProps {
  /** What the user sees: skill or server name, or "New skill". */
  name: string
  /** On-disk path for the source file (shown small under the name). */
  path?: string
  /** Which editor: names the list Back returns to. */
  kind: keyof typeof LIST
  /** A mark before the name (a connector's logo). */
  leading?: ReactNode
  /** Whether the editor's working copy differs from the persisted one. */
  dirty: boolean
  /** Whether the working copy has zod validation errors. */
  invalid: boolean
  /** Whether a save mutation is currently in flight. */
  saving: boolean
  /** Latest save / create error message — surfaced inline. */
  error?: string | null
  /** First validation error message (when ``invalid``) — shown as a hint. */
  validationHint?: string | null
  /** Form/Raw toggle. Hide by leaving both ``mode`` and ``onModeChange`` unset. */
  mode?: 'form' | 'raw'
  onModeChange?: (next: 'form' | 'raw') => void
  /** Called when Back is pressed. */
  onBack?: () => void
}

export function EditorSubHeader({
  name,
  path,
  kind,
  leading,
  dirty,
  invalid,
  saving,
  error,
  validationHint,
  mode,
  onModeChange,
  onBack,
}: EditorSubHeaderProps) {
  useUnsavedSettings(dirty || saving)
  const showToggle = mode != null && onModeChange != null
  const parent = pageLabel(LIST[kind])

  return (
    <div className="sticky top-0 z-10 shrink-0 border-b border-(--color-border-subtle) bg-(--bg-page)" data-editor-kind={kind}>
      {onBack && (
        // Where Settings has its bar (a phone, a narrow window) its ‹ is this
        // Back: one way up, not a second "‹ Skills" under it.
        <div className={cn(PAGE_BODY, 'pt-4 settings-alone:hidden')}>
          <Button type="button" variant="quiet" className="-ml-3" aria-label={`Back to ${parent}`} onClick={onBack}>
            <ChevronLeft size={12} className="size-3" aria-hidden="true" />
            {parent}
          </Button>
        </div>
      )}
      {/* Phones: the switch drops to a second row, so the name and path keep
          the width instead of a few characters. */}
      <header className={cn(PAGE_BODY, 'flex items-center gap-3 pt-2 pb-4 max-sm:flex-wrap', !onBack && 'pt-6 md:pt-8')}>
        {leading}
        <div className="min-w-0 flex-1">
          <h1 className={cn('truncate', TEXT.pageTitle)}>{name}</h1>
          {path && <p className={cn('font-mono', TEXT.hint)}><MiddleCut text={path} /></p>}
        </div>

        {showToggle && (
          <div data-editor-mode="" className="max-sm:order-last max-sm:w-full">
            <Tabs value={mode} onValueChange={(v) => onModeChange(v as 'form' | 'raw')}>
              <TabsList className="max-sm:w-full">
                <TabsTrigger value="form" className="px-2 text-xs max-sm:flex-1">Form</TabsTrigger>
                <TabsTrigger value="raw" className="px-2 text-xs max-sm:flex-1">Source</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        )}
      </header>
      {(error || (invalid && validationHint)) && (
        <div className={cn(PAGE_BODY, 'pb-3')}>
          <Callout tone="error" role="alert" title={error ? "Couldn't save" : 'Fix this to save'}>
            {error ?? validationHint}
          </Callout>
        </div>
      )}
    </div>
  )
}
