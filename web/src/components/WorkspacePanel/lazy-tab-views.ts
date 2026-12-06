import { lazySurface } from '@/lib/lazy-surface'

// Dock views kept out of the startup bundle; prefetched while the app is idle.
export const SchedulerDockView = lazySurface(() => import('../SchedulerPanel/SchedulerDockView'), 'SchedulerDockView')
export const UsageDockView = lazySurface(() => import('../Telemetry/UsageDockView'), 'UsageDockView')
export const AttachmentTabView = lazySurface(() => import('./AttachmentTabView'), 'AttachmentTabView')
export const CommandTabView = lazySurface(() => import('./CommandTabView'), 'CommandTabView')
export const PlanTabView = lazySurface(() => import('./PlanTabView'), 'PlanTabView')
export const ResultTabView = lazySurface(() => import('./ResultTabView'), 'ResultTabView')
export const TerminalSubPanel = lazySurface(() => import('./TerminalSubPanel'), 'TerminalSubPanel')
export const CommitTabView = lazySurface(() => import('./CommitTabView'), 'CommitTabView')
export const DiffTabView = lazySurface(() => import('./DiffTabView'), 'DiffTabView')
