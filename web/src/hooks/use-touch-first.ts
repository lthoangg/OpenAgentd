/**
 * Whether the device is driven by touch first (`pointer: coarse`): a tablet,
 * not a laptop with a touchscreen and a trackpad. Layout follows the input:
 * a tablet gets iPadOS-style overlays, a desktop window pushes its columns.
 */
import { useMediaQuery } from '@/hooks/use-media-query'

export function useTouchFirst(): boolean {
  return useMediaQuery('(pointer: coarse)')
}
