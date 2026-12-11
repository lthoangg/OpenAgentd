# Image generation as a plugin

Image and video generation is not built in (since v4.0.0): it is the
`media-generation` plugin, kept outside this repository (by default
`../plugins/plugins/media-generation` next to the checkout; `MEDIA_PLUGIN_DIR`
overrides it). The journey installs it, sets it up, and generates an image.

## Sub-features

- Settings → Plugins: Reload finds the plugin; its card lists the
  `workspace` ("reads and writes files in the session's workspace") and
  `credentials` (openai, codex, googlegenai) permissions.
- Its settings form: the image model and the OpenAI API base URL.
- `generate_image` through `mcp` (`server: media-generation`): the PNG lands
  in the session's workspace and the tool answers `![prompt](file.png)`.
- `credentials.get("openai")`: the key saved under Models reaches OpenAI.
- The reply shows the image, loaded from the workspace.

## How to get to it (user POV)

- `agentd plugin add <folder>` (or copy the folder into the plugins folder),
  then Settings → search "plugins" → Plugin folders → Reload; open the row
  for its settings.
- In chat, ask for an image; the agent calls the plugin's tool through `mcp`.

## Driving it with Playwright

- The journey copies the plugin into `<sandbox>/config/plugins/` and adds
  `127.0.0.1` to the copy's `permissions.net`, so its OpenAI base URL can be
  the stub (`modelUrl`), which answers `POST /v1/images/generations` with a
  1x1 PNG and logs it as `"protocol": "images"`.
- It saves an OpenAI key with `POST /settings/providers/openai/credentials`
  when none is saved (both widths share the server).
- The stub's `drive:mcp {…}` directive makes the model call the tool.
- Cross-checks: the PNG's magic bytes on disk, the Markdown in the session
  history, and the images request's `Authorization` header.

## Gotchas

- After a tool result the stub's reply repeats the first Markdown image the
  result holds, as a model would; that is what puts the image in the reply.
  The journey checks the image actually loaded (`naturalWidth`), not just
  that an `<img>` exists.
