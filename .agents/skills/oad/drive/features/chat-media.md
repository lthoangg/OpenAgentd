# Images, video and audio in a reply

`![alt](path)` in a reply draws the workspace file in the chat: an image, or
the native player for a video or audio file (chosen by extension). The path
may be relative or the full path inside the workspace.

## Sub-features

- An image opens the full-screen lightbox.
- A video and an audio file have the native controls; neither starts by itself.
- Audio shows its alt text as a title above the player, and the file name below.
- A file that cannot load shows a placeholder with its title and file name.

## How to get to it (user POV)

- Ask the agent for a file and to show it, or send
  `![New voice](out/voice.m4a)` to the stub, which echoes it.

## Gotchas

- The stub repeats the first 200 characters of a prompt, so each file goes in
  its own message.
- `.agents/skills/oad/drive/scripts/media/` holds the tiny clip and the silent
  voice file it plays.
- Media at another website is `remote-media`.
