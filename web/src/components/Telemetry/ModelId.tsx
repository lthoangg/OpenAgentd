/**
 * A model as Usage shows it: `provider:model` in mono, like everywhere else
 * (see ui/model-name), so it can be matched against logs and config.
 */
import { ModelName } from '@/components/ui/model-name'

export function ModelId({ id, className }: { id: string; className?: string }) {
  return <ModelName id={id} className={className} />
}
