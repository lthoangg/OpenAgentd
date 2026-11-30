/**
 * The icon a plugin names for its panel (a Lucide name, kebab case). Only a
 * small set ships with the app, so a plugin cannot pull the whole icon
 * library into the bundle; any other name shows a puzzle piece.
 */
import {
  BarChart3, Bell, BookOpen, Bot, Bug, Calendar, CheckSquare, Cloud, Code, Database, FileText, Flag, Gauge,
  GitPullRequest, Globe, Layers, LayoutDashboard, List, MessageSquare, Package, Puzzle, Rocket, ScrollText,
  Search, Settings, Shield, Sparkles, Table, Terminal, Wrench, type LucideIcon,
} from 'lucide-react'

const ICONS: Record<string, LucideIcon> = {
  'bar-chart-3': BarChart3, bell: Bell, 'book-open': BookOpen, bot: Bot, bug: Bug, calendar: Calendar,
  'check-square': CheckSquare, cloud: Cloud, code: Code, database: Database, 'file-text': FileText, flag: Flag,
  gauge: Gauge, 'git-pull-request': GitPullRequest, globe: Globe, layers: Layers, 'layout-dashboard': LayoutDashboard,
  list: List, 'message-square': MessageSquare, package: Package, puzzle: Puzzle, rocket: Rocket,
  'scroll-text': ScrollText, search: Search, settings: Settings, shield: Shield, sparkles: Sparkles, table: Table,
  terminal: Terminal, wrench: Wrench,
}

export function PluginIcon({ name, size = 12, className = 'shrink-0' }: { name?: string | null; size?: number; className?: string }) {
  const Icon = (name && ICONS[name]) || Puzzle
  return <Icon size={size} className={className} aria-hidden="true" />
}
