# Workspaces

The workspaces in the sidebar. Each call opens a card; the change applies only
when the user taps **Apply**. One card per response.

| Request | Call |
|---|---|
| Add a folder | `team(action='add_workspace', workspace='<absolute path>')` |
| Remove or hide one | `team(action='hide_workspace', workspace='<name or path>')`: its sessions and files stay |
| Point one at another folder | `team(action='relocate_workspace', workspace='<name or path>', folder='<absolute path>')` |

`team(action='list')` shows the registered workspaces and their paths.

## Relocate

Sessions, worktrees, automations and groups move with it. `folder` must
exist. The old folder may still exist; it is left as it is.

Renaming or moving a repository on disk:

1. Check that no session is running there.
2. Move it with `shell`: `mv <old> <new>`.
3. Relocate the workspace to `<new>`.

- A worktree follows its repository: relocate the repository.
- A session cannot relocate its own workspace. Do it from Chat, or tell the
  user to use **Change folder…** on the workspace in the sidebar.
- Refused while a session there is running: ask the user to stop it.
- From a terminal: `agentd workspace relocate <old> <new>`.
