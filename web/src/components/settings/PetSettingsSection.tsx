/**
 * Settings → Desktop → Desktop pet (macOS and Windows app): a pixel pet
 * (a cat, a duck or a crab) that walks along the bottom of the screen and
 * shows agent notifications in its bubble. Off by default; the shell
 * stores the settings.
 */
import { useEffect, useRef, useState } from 'react'

import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Switch } from '@/components/ui/switch'
import { Callout } from '@/components/ui/callout'
import { Skeleton } from '@/components/ui/skeleton'
import { listenPetSettings, readPetSettings, updatePetSettings, type PetSettings } from '@/lib/pet-setting'
import { BODY_COLOURS } from '@/pet/sprites'
import { CHARACTER_TRAITS, type BubbleKinds, type PetCharacter, type PetColour, type PetMovement, type PetSize } from '@/pet/state'

type Patch = Partial<Omit<PetSettings, 'position'>>

const CHARACTERS = (Object.keys(CHARACTER_TRAITS) as PetCharacter[]).map((value) => ({ value, label: CHARACTER_TRAITS[value].label }))

const COLOURS: ReadonlyArray<{ value: PetColour; label: string }> = [
  { value: 'orange', label: 'Orange' },
  { value: 'paper', label: 'Paper' },
  { value: 'bark', label: 'Bark' },
  { value: 'blue', label: 'Blue' },
]

const SIZES: ReadonlyArray<{ value: PetSize; label: string }> = [
  { value: 'small', label: 'Small' },
  { value: 'medium', label: 'Medium' },
  { value: 'large', label: 'Large' },
]

const MOVEMENTS: ReadonlyArray<{ value: PetMovement; label: string }> = [
  { value: 'still', label: 'Stay put' },
  { value: 'calm', label: 'Calm' },
  { value: 'playful', label: 'Playful' },
  { value: 'chaotic', label: 'Chaotic' },
]

const KINDS: ReadonlyArray<{ key: keyof BubbleKinds; label: string; description: string }> = [
  { key: 'inputNeeded', label: 'Questions', description: 'An agent stopped to ask you something. Stays until answered.' },
  { key: 'assistantDone', label: 'Finished replies', description: 'A reply finished or failed. Fades after a few seconds.' },
]

export function PetSettingsSection() {
  const [settings, setSettings] = useState<PetSettings | null>(null)
  /** Counts writes: only the latest one's answer is applied. */
  const writeRef = useRef(0)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    void readPetSettings().then((value) => {
      if (!cancelled) setSettings(value)
    })
    // The tray turns it on and off too.
    void listenPetSettings((value) => {
      if (!cancelled) setSettings(value)
    }).then((stop) => {
      if (cancelled) stop()
      else unlisten = stop
    })
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])

  if (settings === null) {
    return (
      <PanelSection title="Desktop pet" flush>
        <div role="status" aria-label="Loading pet settings" className="space-y-2 px-4 py-3">
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      </PanelSection>
    )
  }

  const change = (patch: Patch) => {
    const previous = settings
    setSettings({ ...settings, ...patch })
    setError(null)
    // Only the latest write's answer counts: an older one settling after it
    // (a failure rolling back, or a stale success) would undo the newer choice.
    const write = ++writeRef.current
    updatePetSettings(patch).then(
      (saved) => {
        if (write === writeRef.current) setSettings(saved)
      },
      (err: unknown) => {
        if (write !== writeRef.current) return
        setSettings(previous)
        setError(err instanceof Error ? err.message : String(err))
      },
    )
  }
  const on = settings.enabled

  return (
    <PanelSection title="Desktop pet" flush>
      {error && (
        <div className="px-4 py-3">
          <Callout tone="error" role="alert" title="Couldn't save the pet setting">{error}</Callout>
        </div>
      )}
      <PanelRow
        label="Show a desktop pet"
        htmlFor="pet-enabled"
        description="A small pet walks along the bottom of your screen and reacts to your agents. It never takes focus."
      >
        <Switch id="pet-enabled" checked={settings.enabled} onCheckedChange={(enabled) => change({ enabled })} />
      </PanelRow>
      {/* Its options show once it is on, and the kinds of notification once its
          bubble shows them: a row that cannot be used takes no room. */}
      {on && (
        <>
        <PanelRow label="Character" description="Each walks its own way.">
          <SegmentedControl label="Character" value={settings.character} onChange={(character) => change({ character })} options={CHARACTERS} />
        </PanelRow>
        <PanelRow label="Color">
          <SegmentedControl
            label="Color"
            value={settings.colour}
            onChange={(colour) => change({ colour })}
            options={COLOURS.map((c) => ({
              ...c,
              icon: <span aria-hidden="true" className="inline-block size-2.5 rounded-full border border-(--color-border-strong)" style={{ background: BODY_COLOURS[c.value] }} />,
            }))}
          />
        </PanelRow>
        <PanelRow label="Size">
          <SegmentedControl label="Size" value={settings.size} onChange={(size) => change({ size })} options={SIZES} />
        </PanelRow>
        <PanelRow label="Movement" description="How much it runs about. Drag it anywhere, or onto another display.">
          <SegmentedControl label="Movement" value={settings.movement} onChange={(movement) => change({ movement })} options={MOVEMENTS} />
        </PanelRow>
        <PanelRow
          label="Show notifications in its bubble"
          htmlFor="pet-bubbles"
          description="Instead of the system banner. Whenever the pet is hidden, the system banner is used."
        >
          <Switch id="pet-bubbles" checked={settings.bubbles} onCheckedChange={(bubbles) => change({ bubbles })} />
        </PanelRow>
        {settings.bubbles && KINDS.map((kind) => (
          <PanelRow key={kind.key} label={kind.label} htmlFor={`pet-kind-${kind.key}`} description={kind.description} className="pl-8">
            <Switch
              id={`pet-kind-${kind.key}`}
              checked={settings.bubbleKinds[kind.key]}
              onCheckedChange={(checked) => change({ bubbleKinds: { ...settings.bubbleKinds, [kind.key]: checked } })}
            />
          </PanelRow>
        ))}
        <PanelRow
          label="Show pet while OpenAgentd is in front"
          htmlFor="pet-front"
          description="By default it steps aside while you use the app."
        >
          <Switch id="pet-front" checked={settings.showWhenFrontmost} onCheckedChange={(showWhenFrontmost) => change({ showWhenFrontmost })} />
        </PanelRow>
        <PanelRow label="Climb on windows" htmlFor="pet-climb" description="When playful or chaotic, it jumps onto the windows you have open and rides along as they move.">
          <Switch id="pet-climb" checked={settings.climb} onCheckedChange={(climb) => change({ climb })} />
        </PanelRow>
        </>
      )}
    </PanelSection>
  )
}
