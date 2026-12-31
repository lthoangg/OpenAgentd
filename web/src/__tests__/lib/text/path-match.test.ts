import { describe, expect, it } from 'bun:test'

import { matchesPath } from '@/lib/text/path-match'

const PALETTE = 'web/src/components/CommandPalette.tsx'

describe('matchesPath', () => {
  it.each([
    ['cmdpal', PALETTE],
    ['comandpalette', PALETTE],
    ['alette', PALETTE],
    ['ibar', 'src/components/Sidebar.tsx'],
    ['wsp panel', 'web/src/components/WorkspacePanel.tsx'],
    ['palette command', PALETTE],
    ['dockcom', 'docker-compose.yml'],
    ['nav bar', 'web/src/components/phone/PhoneNavBar.tsx'],
    ['src/main.rs', 'appv3/crates/cli/src/main.rs'],
    ['srcmain', 'appv3/crates/cli/src/main.rs'],
    ['step2', 'docs/step-2.md'],
    ['tieng viet', 'docs/Tiếng Việt.md'.normalize('NFD')],
  ])('takes %s for %s', (query, path) => {
    expect(matchesPath(path, query)).toBe(true)
  })

  it.each([
    ['lgoin', 'web/src/components/PlanReview/KeepGoingControl.tsx'],
    ['lgoin', 'mobile/android-plugin/android/settings.gradle'],
    ['duong', 'desktop/src-tauri/src/config.rs'],
    ['lgoin', 'appv3/crates/plugins/src/going_online.rs'],
  ])('refuses %s for %s, whose letters are only scattered', (query, path) => {
    expect(matchesPath(path, query)).toBe(false)
  })
})
