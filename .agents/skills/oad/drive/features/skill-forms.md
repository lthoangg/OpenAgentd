# Command files and skill forms

A prompt file in a project's .agents/commands folder runs as a skill: `/name args` with
`$ARGUMENTS` replaced. A skill whose frontmatter has `form:` asks its
arguments in a form.

## Sub-features

- The `/` menu lists command files as skills.
- Picking a form skill, or sending a bare `/name`, opens the form (a dialog
  on desktop, a bottom sheet on a phone); `/name text` sends as typed.
  Cancel on a form opened from the box puts `/name` back in it.
- Send posts `/name` and a `- Label: answer` line per answer; a toggle
  answers Yes or No.
- ⌘K lists each form skill under Skills.

## How to get to it (user POV)

- **Desktop and phone:** type `/` and pick the skill, or send `/name`.
- **Desktop:** ⌘K, search the form's title.

## Driving it with Playwright

- The journey writes a command file and a form skill under `code/demo/.agents/`
  named after `ctx.run`.
- Cross-check: `ctx.modelRequests()` holds the substituted command body, and
  the skill body with the form's answer lines.

## Gotchas

- The phone's bottom sheet also has role `dialog` with the form's title.
