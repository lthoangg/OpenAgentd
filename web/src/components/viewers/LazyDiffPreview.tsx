/**
 * ``DiffPreview`` for views that load with the app (the Changes peek, a
 * commit's files): its code, and the virtualizer under it, load when the
 * first diff opens, not at startup.
 */
import { lazySurface } from '@/lib/lazy-surface'

export const LazyDiffPreview = lazySurface(() => import('./DiffPreview'), 'DiffPreview')
