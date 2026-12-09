import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/**
 * A small action beside a tool row's header (Open in Preview, Open plan,
 * View image): a secondary xs button, 24px on desktop and 36px on touch. An
 * action, so a button's look, not a chip's (chips are labels).
 */
export const TOOL_CHIP_CLASS = cn(buttonVariants({ variant: 'secondary', size: 'xs' }), 'ml-2 align-middle pointer-coarse:min-h-9')
