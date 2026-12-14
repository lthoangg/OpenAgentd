/**
 * AgentProfileTag — the agent profile a session runs as, small and muted
 * beside its title. The header shows it only for a profile other than the
 * default one (``headerProfileName``).
 */
import { cn } from '@/lib/utils'

export function AgentProfileTag({ name, className }: { name: string; className?: string }) {
  return (
    <span data-agent-profile="" className={cn('shrink-0 text-meta font-normal text-(--color-text-muted)', className)}>
      <span className="sr-only">Agent: </span>
      {name}
    </span>
  )
}
