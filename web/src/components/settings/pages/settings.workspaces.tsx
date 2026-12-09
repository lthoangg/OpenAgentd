/**
 * Settings → Workspaces — the groups that decide which workspaces' agents
 * may message each other. Changes apply at once, so the page has no save bar.
 */
import { SettingsPage } from '@/components/settings/SettingsPage'
import { PanelSection } from '@/components/ui/panel-section'
import { WorkspaceGroupsSettings } from '@/components/settings/WorkspaceGroupsSettings'

export function WorkspacesSettingsPage() {
  return (
    <SettingsPage
      title="Workspaces"
      description="Let agents in one workspace ask sessions in another, such as your infrastructure workspace."
    >
      <PanelSection
        title="Groups"
        description="Workspaces in the same group can message each other. Chat, the workspace for sessions without a folder, reaches every one."
        flush
      >
        <WorkspaceGroupsSettings />
      </PanelSection>
    </SettingsPage>
  )
}
