# Stage canvas: one Preview tab, .html file tabs, Plan and Result

The canvas (redesign Phase 4) has one Preview tab, local only: a page the
agent or the user opens replaces the one it shows. An .html file opens as a
file tab with its source and **Open in Preview**; pages render only in the
Preview tab (a link to an .html page in the chat opens it there directly). A plan chat gets a Plan tab once a
plan exists and a Result tab once it has a goal.

## Sub-features

- A second `preview` open shows its page in the same Preview tab; the first
  page's tab and frame are gone.
- Find file → an .html file: the tab shows its text, no Rendered view;
  Open in Preview shows the page there, and its button works.
- No Plan or Result tab before a plan; approving a plan with keep going
  brings both; Result shows the Done when lines and the outcome.

## How to get to it (user POV)

- Ask the agent to open two local pages one after the other.
- Open an .html file from Find file or a file chip.
- Approve a plan with Approve and keep going, then open Result from "+".

## Driving it with Playwright

- `STAGE_SHOTS=<folder>` also saves each checked screen in dark and light
  as `<folder>/<step>/<name>-<width>-<theme>.png`.
- The rendered page is the Preview tab's iframe, `Preview page of <path>`.

## Gotchas

- A phone runs only the .html file steps: the agent's Preview tab opens
  from the tool row there, and the plan sheet covers the canvas.
- The stub cannot pass a goal check, so Result is shown while the goal
  works; the Met state is covered by `ResultTabView.test.tsx`.
