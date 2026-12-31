# <img src="https://raw.githubusercontent.com/iamqazolp/vscode-gradient-themes/main/media/icon-animated.gif" width="38" height="38" align="top" alt="" /> VSCode Gradient Themes

**Soft color washes for your editor.** Pick one of 41 themes, or lay a gentle gradient over the theme you already love.

[![Get it on the VS Code Marketplace](https://img.shields.io/badge/VS%20Code-Marketplace-38bdf8)](https://marketplace.visualstudio.com/items?itemName=iamqazolp.vscode-gradient-themes)
[![Latest release](https://img.shields.io/github/v/release/iamqazolp/vscode-gradient-themes?label=Release&color=22c55e)](https://github.com/iamqazolp/vscode-gradient-themes/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-a855f7.svg)](https://github.com/iamqazolp/vscode-gradient-themes/blob/main/LICENSE)

![A plain editor filling with color, a wall of themes, then palettes changing in Gradient Studio](https://raw.githubusercontent.com/iamqazolp/vscode-gradient-themes/main/media/screenshots/promo.webp)

## Get Started

1. Install **VSCode Gradient Themes** from the Extensions view, then click **Reload Window** when it asks.
2. Press `Ctrl/Cmd + K`, then `Ctrl/Cmd + T`, and pick a theme that starts with **Gradient**.
3. Click **Studio** in the status bar to try other palettes.

## Keep the Theme You Have

One Dark, Catppuccin, GitHub, the VS Code default: the wash goes on top of any of them. `Alt/Option + Shift + 0` turns it off and on.

![The default VS Code theme, before and after adding the color wash](https://raw.githubusercontent.com/iamqazolp/vscode-gradient-themes/main/media/screenshots/before-after.jpg)

## Or Pick a New One

Twelve soft palettes, each in light and dark, and each with its own matching gradient:

![Twelve theme pairs, light on the left and dark on the right](https://raw.githubusercontent.com/iamqazolp/vscode-gradient-themes/main/media/screenshots/theme-pairs.jpg)

There are 17 more:

| | Light | Dark |
| :--- | :--- | :--- |
| **Four colors** | Light | Dark |
| **Blue** | Glacier Light | Glacier Dark |
| **Green** | Matcha Light | Pine Dark |
| **Pink** | Rose Light | Berry Dark |
| **Warm** | Cream Light | Espresso Dark |
| **Purple** | Iris Light | Plum Dark |
| **True black** | | Midnight |
| **Colorblind-friendly** | Colorblind Light | Colorblind Dark |
| **High contrast** | High Contrast Light | High Contrast Dark |

* **Colorblind** themes mark added and removed lines in blue and orange, and keep code colors distinct for red-green color blindness.
* **Midnight** and **High Contrast** start without the color wash. Pick a palette in Studio if you want it there.
* **Day and night:** run **Gradient Themes: Follow System Light / Dark Mode** from the Command Palette to switch along with your system.

## Gradient Studio

![Gradient Studio in light and dark](https://raw.githubusercontent.com/iamqazolp/vscode-gradient-themes/main/media/screenshots/studio.jpg)

* **Roll the dice** for a new look, or browse 42 palettes and mix your own.
* **Breathe** lets the colors drift slowly while you work.
* **Save as Theme** turns any palette into a regular light and dark theme.
* **Pin to Project** gives a project its own colors, so you can tell your windows apart.
* **Copy Code** shares a palette as a short code. Your palettes also follow you through Settings Sync.
* **Color each part separately:** editor, explorer, chat, terminal, bars, selection and code.

## Shortcuts

| Action | `Alt/Option + Shift +` |
| :--- | :---: |
| Open Studio | `P` |
| Random palette | `G` |
| Previous palette | `Z` |
| Color wash on / off | `0` |
| Stronger / softer | `=` / `-` |
| Breathe | `B` |
| One wash / separate panels | `S` |
| Code color mode | `C` |
| Swap corner colors | `R` |

To change them, open **Keyboard Shortcuts** and search for `Gradient Themes`.

## Questions

**VS Code says my installation "appears to be corrupt".**
That's expected. Themes can't draw gradients on their own, so the color wash adds its styles to one of VS Code's own files, and VS Code notices the change. Click the gear on the message and choose **Don't Show Again**.

**How do I remove it?**
Run **Gradient Themes: Disable Gradient Overlay** to put that file and your editor settings back. The themes still work without the wash. Uninstalling the extension does the same cleanup.

**The gradient isn't showing.**
Reload the window first. On a Mac, VS Code may also need permission under **System Settings > Privacy & Security > App Management**. If a VS Code update removes the wash, the extension adds it back and asks you to reload.

**Will it slow VS Code down?**
Typing and idle use stay close to plain VS Code. Scrolling takes some extra graphics work, because every code word is painted with a gradient. On battery, you can turn **Syntax** off in Studio to avoid that.

**Does it collect anything?**
No. Usage events are only written to an Output panel on your own computer, and nothing is sent to me or anyone else. The one command that goes online, **Show Extension Telemetry & Marketplace Stats**, only looks up public download and star counts when you run it.

**Does it work in Cursor, Windsurf or Antigravity?**
It's made to work in editors built on VS Code, but VS Code itself gets the most testing. If you can't find it in your editor's store, download the `.vsix` file from the [latest release](https://github.com/iamqazolp/vscode-gradient-themes/releases/latest) and run **Extensions: Install from VSIX...** from the Command Palette. If something looks off, please [open an issue](https://github.com/iamqazolp/vscode-gradient-themes/issues).

---

MIT © [iamqazolp](https://github.com/iamqazolp) · [Changelog](https://github.com/iamqazolp/vscode-gradient-themes/blob/main/CHANGELOG.md) · [Make your own theme](https://github.com/iamqazolp/vscode-gradient-themes/blob/main/COLOR_GUIDE.md)
