// An example of plugin API 1: a tool, a palette command, a panel and settings.
import { defineTool, settings } from "openagentd";

/** The heading the notes start with, from the saved settings. */
function heading(): string {
  const s = settings();
  return `Release notes for ${s.repo} (${s.style})`;
}

export default {
  tools: [
    defineTool({
      name: "latest_notes",
      description: "The release notes heading for the configured repository.",
      readOnly: true,
      input: { type: "object", properties: {} },
      run: () => heading(),
    }),
  ],
  commands: {
    draftNotes(ctx: any) {
      ctx.toast(`Drafting notes for ${ctx.settings.repo}`, "success");
      ctx.openPanel("notes");
      ctx.composeMessage(`Draft the release notes for ${ctx.settings.repo} from the commits since the last tag.`);
    },
  },
};
