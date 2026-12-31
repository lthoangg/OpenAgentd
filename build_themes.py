#!/usr/bin/env python3
"""
Builds and installs the "VSCode Gradient Themes" Extension
(`iamqazolp.vscode-gradient-themes`).

Designed for effortless, eye-friendly code reviewing:
1. ICE-COLD ANTARCTIC / GLACIAL ATMOSPHERE:
   - Whisper-soft frost gradients at the window perimeter that melt into a crisp,
     high-contrast snow-white (Light) or deep polar-slate (Dark) code editor canvas.
2. CALM, DESATURATED MONOCHROMATIC SYNTAX PALETTES:
   - High luminance contrast (AAA readability) with muted slate/glacial tones so reading
     code or reviewing diffs never strains the eyes.
3. OPAQUE FROSTED STICKY SCROLL & POPUPS:
   - Prevents scrolling code lines from bleeding through Sticky Scroll headers.
"""

import argparse
import html
import json
import os
import subprocess
from pathlib import Path

REPO_DIR = Path(__file__).resolve().parent
PACKAGE_JSON_PATH = REPO_DIR / "package.json"
PREVIEW_HTML = REPO_DIR / "theme_preview.html"
CUSTOM_THEMES_JSON = REPO_DIR / "palettes" / "custom_themes.json"
VSCODE_EXT_JSON = Path(os.path.expanduser("~/.vscode/extensions/extensions.json"))
VSCODE_SETTINGS_JSON = Path(os.path.expanduser("~/Library/Application Support/Code/User/settings.json"))


def get_extension_version() -> str:
    pkg = json.loads(PACKAGE_JSON_PATH.read_text(encoding="utf-8"))
    return str(pkg["version"])


EXT_VERSION = get_extension_version()
EXT_DIR = Path(os.path.expanduser(f"~/.vscode/extensions/iamqazolp.vscode-gradient-themes-{EXT_VERSION}"))


def render_themes(items: list[dict]) -> list[dict]:
    """Turn palettes into complete VS Code themes using lib/theme-factory.js.

    The extension uses the same module for "Save Palette as Theme", so it lives in JavaScript.
    """
    payload = [
        {
            "label": item["label"],
            "type": item["type"],
            "palette": item.get("palette"),
            "stops": item.get("stops"),
            "overrides": item.get("overrides"),
        }
        for item in items
    ]
    result = subprocess.run(
        ["node", str(REPO_DIR / "lib" / "theme-factory.js")],
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    if result.returncode != 0:
        raise SystemExit(f"theme-factory.js failed:\n{result.stderr}")
    return json.loads(result.stdout)


# ===========================================================================
# ICE-COLD ANTARCTIC & WHISPER-FROST SINGLE-COLOR GRADIENT THEMES
# ===========================================================================

# 1. 💙 PURE BLUE GRADIENT — LIGHT ("Antarctic Glacier Ice" 7%–22%)
PURE_BLUE_LIGHT = {
    "gradient_stops": [
        "#D8ECFD",  # 0.00: 22% Arctic Glacier Blue
        "#E6F3FE",  # 0.33: 15% Pack-Ice Mist
        "#F2F8FF",  # 0.66: 10% Frosted Snowdrift
        "#FAFDFF",  # 1.00: 7% Antarctic Snow White
    ],
    "line_num": "#7A99B8",
    "selection": "#3B82F624",
    "selection_inactive": "#3B82F614",
    "selection_highlight": "#60A5FA20",
    "word_highlight": "#3B82F618",
    "word_highlight_strong": "#2563EB24",
    "find_match": "#60A5FA40",
    "find_match_highlight": "#3B82F622",
    "scrollbar": "#60A5FA38",
    "scrollbar_hover": "#3B82F658",
    "fg": "#122238",                    # Crisp Polar Slate
    "fg_muted": "#3B5575",              # Soft Glacial Slate
    "fg_dim": "#6B87A8",                # Whisper Frost Slate
    "comment": "#6B87A8",
    "docstring": "#2E5B88",
    "badge_fg": "#FFFFFF",
    "ansi_black": "#122238",
    "ansi_white": "#EBF4FC",
    "red_star": "#1D4E8F",              # Keywords: Clear Glacier Blue
    "orange_blend": "#3A5E85",          # Parameters: Soft Steel Blue
    "yellow_star": "#265278",           # Types/Classes: Fjord Slate
    "green_star": "#206678",            # Strings: Icy Arctic Teal-Blue
    "teal_blend": "#2E6FB0",            # Operators: Pack-Ice Blue
    "blue_star": "#185A9E",             # Functions: Crisp Ice Sapphire
    "blue_accent": "#2563EB",
    "prop_blue": "#304F73",             # Properties: Polar Slate
    "purple_blend": "#2C5080",          # Numbers: Ice Cobalt
}

# 2. 💙 PURE BLUE GRADIENT — DARK ("Antarctic Polar Night")
PURE_BLUE_DARK = {
    "gradient_stops": [
        "#090E16",  # 0.00: Deep Polar Night
        "#0D1522",  # 0.33: Subzero Navy Slate
        "#121E30",  # 0.66: Cold Glacial Slate
        "#162438",  # 1.00: Arctic Midnight
    ],
    "line_num": "#4E6A8A",
    "selection": "#3B82F633",
    "selection_inactive": "#3B82F61C",
    "selection_highlight": "#60A5FA24",
    "word_highlight": "#38BDF820",
    "word_highlight_strong": "#60A5FA30",
    "find_match": "#38BDF840",
    "find_match_highlight": "#3B82F628",
    "scrollbar": "#60A5FA28",
    "scrollbar_hover": "#93C5FD48",
    "fg": "#E2ECF7",                    # Crisp Snow-Ice White
    "fg_muted": "#94B0CE",              # Muted Frost Slate
    "fg_dim": "#5A7696",                # Quiet Polar Grey-Blue
    "comment": "#5A7696",
    "docstring": "#7AA8D6",
    "badge_fg": "#FFFFFF",
    "ansi_black": "#090E16",
    "ansi_white": "#E2ECF7",
    # Calm Antarctic Frost Syntax Palette
    "red_star": "#7CC0F8",              # Keywords: Clear Glacier Sky
    "orange_blend": "#94B8D8",          # Parameters: Frost Steel
    "yellow_star": "#A8C7FA",           # Types: Pale Arctic Ice
    "green_star": "#7AC7D4",            # Strings: Frozen Seafoam-Ice
    "teal_blend": "#88B8E6",            # Operators: Pack-Ice Blue
    "blue_star": "#9CD2FC",             # Functions: Crisp Ice Blue
    "blue_accent": "#3B82F6",
    "prop_blue": "#B0CBE8",             # Properties: Pale Snow-Slate
    "purple_blend": "#8CA8E8",          # Numbers: Polar Twilight Blue
}

# 3. 💚 PURE GREEN GRADIENT — LIGHT ("Glacial Mint Ice" 7%–22%)
PURE_GREEN_LIGHT = {
    "gradient_stops": [
        "#D6F3E0",  # 0.00: 22% Mint Glacier Ice
        "#E5F8EC",  # 0.33: 15% Jade Mist
        "#F2FCF6",  # 0.66: 10% Botanical Snow
        "#FAFEFC",  # 1.00: 7% Alpine Snow White
    ],
    "line_num": "#749C84",
    "selection": "#16A34A22",
    "selection_inactive": "#16A34A12",
    "selection_highlight": "#22C55E1E",
    "word_highlight": "#10B98118",
    "word_highlight_strong": "#15803D22",
    "find_match": "#22C55E38",
    "find_match_highlight": "#16A34A20",
    "scrollbar": "#4ADE8038",
    "scrollbar_hover": "#22C55E58",
    "fg": "#102419",
    "fg_muted": "#355944",
    "fg_dim": "#638A73",
    "comment": "#638A73",
    "docstring": "#286140",
    "badge_fg": "#FFFFFF",
    "ansi_black": "#102419",
    "ansi_white": "#EBF7F0",
    "red_star": "#185936",
    "orange_blend": "#38664A",
    "yellow_star": "#23533D",
    "green_star": "#1F6642",
    "teal_blend": "#266B5A",
    "blue_star": "#14634C",
    "blue_accent": "#16A34A",
    "prop_blue": "#2D523E",
    "purple_blend": "#1F5C4B",
}

# 4. 💚 PURE GREEN GRADIENT — DARK ("Nordic Pine Night")
PURE_GREEN_DARK = {
    "gradient_stops": [
        "#08100C",  # 0.00: Deep Pine Night
        "#0C1812",  # 0.33: Quiet Conifer Slate
        "#112219",  # 0.66: Muted Moss Slate
        "#152A1F",  # 1.00: Dark Alpine Canopy
    ],
    "line_num": "#4E7860",
    "selection": "#22C55E30",
    "selection_inactive": "#22C55E1A",
    "selection_highlight": "#4ADE8022",
    "word_highlight": "#34D3991E",
    "word_highlight_strong": "#4ADE802C",
    "find_match": "#4ADE8038",
    "find_match_highlight": "#22C55E24",
    "scrollbar": "#4ADE8028",
    "scrollbar_hover": "#86EFAC48",
    "fg": "#E2F2E8",                    # Crisp Mint-Snow White
    "fg_muted": "#96C4A8",              # Muted Celadon Slate
    "fg_dim": "#588268",                # Quiet Moss Grey-Green
    "comment": "#588268",
    "docstring": "#78BFA0",
    "badge_fg": "#FFFFFF",
    "ansi_black": "#08100C",
    "ansi_white": "#E2F2E8",
    "red_star": "#7AD99E",              # Keywords: Clear Glacial Mint
    "orange_blend": "#98C9AA",          # Parameters: Frosted Sage
    "yellow_star": "#A6E3BD",           # Types: Pale Celadon Ice
    "green_star": "#74C796",            # Strings: Soft Seafoam Green
    "teal_blend": "#7EC9B8",            # Operators: Eucalyptus Frost
    "blue_star": "#94E0B2",             # Functions: Crisp Alpine Mint
    "blue_accent": "#22C55E",
    "prop_blue": "#B0D9C0",             # Properties: Pale Sage-Slate
    "purple_blend": "#85CCB1",          # Numbers: Muted Jade Frost
}

# 5. 🩷 PURE PINK GRADIENT — LIGHT ("Frosted Sakura Ice" 7%–22%)
PURE_PINK_LIGHT = {
    "gradient_stops": [
        "#FADCEB",  # 0.00: 22% Sakura Ice
        "#FCE8F2",  # 0.33: 15% Rosewater Mist
        "#FEF3F8",  # 0.66: 10% Porcelain Blush
        "#FFFBFE",  # 1.00: 7% Rose-Snow White
    ],
    "line_num": "#A37A8E",
    "selection": "#DB277720",
    "selection_inactive": "#DB277712",
    "selection_highlight": "#EC48991C",
    "word_highlight": "#F43F5E16",
    "word_highlight_strong": "#BE185D22",
    "find_match": "#EC489935",
    "find_match_highlight": "#DB27771E",
    "scrollbar": "#F472B638",
    "scrollbar_hover": "#EC489958",
    "fg": "#26111B",
    "fg_muted": "#5E384A",
    "fg_dim": "#8F6579",
    "comment": "#8F6579",
    "docstring": "#7A3354",
    "badge_fg": "#FFFFFF",
    "ansi_black": "#26111B",
    "ansi_white": "#FBEBF2",
    "red_star": "#7A244B",
    "orange_blend": "#6B3B52",
    "yellow_star": "#752946",
    "green_star": "#6E3550",
    "teal_blend": "#7D3C5A",
    "blue_star": "#8C2D56",
    "blue_accent": "#DB2777",
    "prop_blue": "#5C3246",
    "purple_blend": "#823059",
}

# 6. 🩷 PURE PINK GRADIENT — DARK ("Muted Velvet Rose")
PURE_PINK_DARK = {
    "gradient_stops": [
        "#11090E",  # 0.00: Deep Rosewood Night
        "#1A0F16",  # 0.33: Muted Mulberry Slate
        "#23141E",  # 0.66: Quiet Plum Charcoal
        "#2B1925",  # 1.00: Dark Velvet Berry
    ],
    "line_num": "#875A70",
    "selection": "#EC489930",
    "selection_inactive": "#EC48991A",
    "selection_highlight": "#F472B622",
    "word_highlight": "#FB71851E",
    "word_highlight_strong": "#F472B62C",
    "find_match": "#FB718538",
    "find_match_highlight": "#EC489924",
    "scrollbar": "#F472B628",
    "scrollbar_hover": "#F9A8D448",
    "fg": "#F7E8F0",                    # Crisp Porcelain White
    "fg_muted": "#CFA0B7",              # Muted Rose Slate
    "fg_dim": "#8C6277",                # Quiet Mauve Grey
    "comment": "#8C6277",
    "docstring": "#D996B8",
    "badge_fg": "#FFFFFF",
    "ansi_black": "#11090E",
    "ansi_white": "#F7E8F0",
    "red_star": "#E89BBF",              # Keywords: Soft Frosted Sakura
    "orange_blend": "#D49AB5",          # Parameters: Dusty Blush
    "yellow_star": "#F2B6D2",           # Types: Pale Rose Ice
    "green_star": "#D996B8",            # Strings: Muted Camellia Pink
    "teal_blend": "#CFA0C4",            # Operators: Heather Frost
    "blue_star": "#F0A8C8",             # Functions: Clear Rosewater
    "blue_accent": "#DB2777",
    "prop_blue": "#E0B8CB",             # Properties: Pale Mauve-Slate
    "purple_blend": "#DE92B8",          # Numbers: Muted Peony Rose
}

# 7. 💛 PURE YELLOW GRADIENT — LIGHT ("Sunlit Champagne Ice" 7%–22%)
PURE_YELLOW_LIGHT = {
    "gradient_stops": [
        "#FBECC0",  # 0.00: 22% Honey-Gold Ice
        "#FDF3D6",  # 0.33: 15% Buttercup Mist
        "#FEF9EA",  # 0.66: 10% Ivory Cream
        "#FFFEFA",  # 1.00: 7% Warm Snow White
    ],
    "line_num": "#9C8865",
    "selection": "#D9770620",
    "selection_inactive": "#D9770612",
    "selection_highlight": "#F59E0B1E",
    "word_highlight": "#EAB30818",
    "word_highlight_strong": "#B4530922",
    "find_match": "#F59E0B38",
    "find_match_highlight": "#D977061E",
    "scrollbar": "#FBBF2440",
    "scrollbar_hover": "#F59E0B58",
    "fg": "#241C0E",
    "fg_muted": "#59482B",
    "fg_dim": "#877352",
    "comment": "#877352",
    "docstring": "#705324",
    "badge_fg": "#FFFFFF",
    "ansi_black": "#241C0E",
    "ansi_white": "#FAF3DF",
    "red_star": "#6E470B",
    "orange_blend": "#664C22",
    "yellow_star": "#754A0E",
    "green_star": "#5E4B24",
    "teal_blend": "#6B532A",
    "blue_star": "#7A5211",
    "blue_accent": "#D97706",
    "prop_blue": "#544326",
    "purple_blend": "#7D4E14",
}

# 8. 💛 PURE YELLOW GRADIENT — DARK ("Warm Espresso Bronze")
PURE_YELLOW_DARK = {
    "gradient_stops": [
        "#110E08",  # 0.00: Deep Espresso Night
        "#19150D",  # 0.33: Dark Umber Slate
        "#221C12",  # 0.66: Muted Bronze Charcoal
        "#2A2317",  # 1.00: Warm Roast Slate
    ],
    "line_num": "#857352",
    "selection": "#EAB3082E",
    "selection_inactive": "#EAB30818",
    "selection_highlight": "#FACC1520",
    "word_highlight": "#FBBF241C",
    "word_highlight_strong": "#FACC152A",
    "find_match": "#FACC1538",
    "find_match_highlight": "#EAB30822",
    "scrollbar": "#FACC1526",
    "scrollbar_hover": "#FDE04745",
    "fg": "#F7F0E2",                    # Crisp Warm Ivory
    "fg_muted": "#C9B792",              # Muted Sand Slate
    "fg_dim": "#877758",                # Quiet Umber Grey
    "comment": "#877758",
    "docstring": "#CFB57E",
    "badge_fg": "#110E08",
    "ansi_black": "#110E08",
    "ansi_white": "#F7F0E2",
    "red_star": "#E0BE6E",              # Keywords: Soft Champagne Gold
    "orange_blend": "#C9AE74",          # Parameters: Warm Sand
    "yellow_star": "#EDD28E",           # Types: Pale Wheat Gold
    "green_star": "#D4B475",            # Strings: Muted Honey-Sand
    "teal_blend": "#C7B083",            # Operators: Warm Linen
    "blue_star": "#E8C87D",             # Functions: Clear Sunlit Gold
    "blue_accent": "#D97706",
    "prop_blue": "#DBC8A0",             # Properties: Pale Ivory-Slate
    "purple_blend": "#D9B262",          # Numbers: Muted Amber Gold
}

# 9. 💜 PURE PURPLE GRADIENT — LIGHT ("Frosted Lavender Ice" 7%–22%)
PURE_PURPLE_LIGHT = {
    "gradient_stops": [
        "#E4D9FC",  # 0.00: 22% Wisteria Ice
        "#EDE6FD",  # 0.33: 15% Lavender Mist
        "#F5F2FE",  # 0.66: 10% Orchid Snow
        "#FCFBFF",  # 1.00: 7% Twilight Snow White
    ],
    "line_num": "#8678A8",
    "selection": "#7C3AED20",
    "selection_inactive": "#7C3AED12",
    "selection_highlight": "#8B5CF61C",
    "word_highlight": "#9333EA16",
    "word_highlight_strong": "#6D28D922",
    "find_match": "#8B5CF635",
    "find_match_highlight": "#7C3AED1E",
    "scrollbar": "#A78BFA38",
    "scrollbar_hover": "#8B5CF658",
    "fg": "#1A122B",
    "fg_muted": "#4A3B69",
    "fg_dim": "#78689A",
    "comment": "#78689A",
    "docstring": "#4E3580",
    "badge_fg": "#FFFFFF",
    "ansi_black": "#1A122B",
    "ansi_white": "#F2EDFE",
    "red_star": "#482882",
    "orange_blend": "#543D7A",
    "yellow_star": "#592E8A",
    "green_star": "#3E3875",
    "teal_blend": "#4C3F7D",
    "blue_star": "#52328C",
    "blue_accent": "#7C3AED",
    "prop_blue": "#433466",
    "purple_blend": "#5E3594",
}

# 10. 💜 PURE PURPLE GRADIENT — DARK ("Deep Cosmic Slate")
PURE_PURPLE_DARK = {
    "gradient_stops": [
        "#0D0A14",  # 0.00: Deep Twilight Void
        "#141020",  # 0.33: Muted Amethyst Slate
        "#1C162D",  # 0.66: Quiet Indigo Charcoal
        "#231C38",  # 1.00: Dark Wisteria Slate
    ],
    "line_num": "#6E5D94",
    "selection": "#8B5CF630",
    "selection_inactive": "#8B5CF61A",
    "selection_highlight": "#A78BFA22",
    "word_highlight": "#C084FC1E",
    "word_highlight_strong": "#A78BFA2C",
    "find_match": "#C084FC38",
    "find_match_highlight": "#8B5CF624",
    "scrollbar": "#A78BFA28",
    "scrollbar_hover": "#D8B4FE48",
    "fg": "#EFEBF9",                    # Crisp Lilac-Snow White
    "fg_muted": "#B6A6D9",              # Muted Wisteria Slate
    "fg_dim": "#756599",                # Quiet Lavender Grey
    "comment": "#756599",
    "docstring": "#B29CE0",
    "badge_fg": "#FFFFFF",
    "ansi_black": "#0D0A14",
    "ansi_white": "#EFEBF9",
    "red_star": "#B99EF0",              # Keywords: Soft Frosted Lavender
    "orange_blend": "#B5A0DC",          # Parameters: Dusty Lilac
    "yellow_star": "#CBB6F8",           # Types: Pale Wisteria Ice
    "green_star": "#A599E8",            # Strings: Muted Periwinkle Frost
    "teal_blend": "#ACA3DE",            # Operators: Iris Mist
    "blue_star": "#C3ADEF",             # Functions: Clear Twilight Lilac
    "blue_accent": "#7C3AED",
    "prop_blue": "#C6B8E8",             # Properties: Pale Lavender-Slate
    "purple_blend": "#B898ED",          # Numbers: Muted Amethyst Frost
}

# ===========================================================================
# PRISM 4-COLOR RAINBOW THEMES (Dialed down to Soft Pearl & Subtle Aurora Slate)
# ===========================================================================
PRISM_RAINBOW_DARK = {
    "gradient_stops": [
        "#0E131D",
        "#0D1618",
        "#0F1714",
        "#151410",
        "#161116",
    ],
    "line_num": "#566E87",
    "selection": "#3B82F630",
    "selection_inactive": "#3B82F61A",
    "selection_highlight": "#60A5FA22",
    "word_highlight": "#34A85320",
    "word_highlight_strong": "#4285F42C",
    "find_match": "#FBBC0438",
    "find_match_highlight": "#34A85324",
    "scrollbar": "#60A5FA28",
    "scrollbar_hover": "#93C5FD48",
    "fg": "#E6EDF5",
    "fg_muted": "#9EB2C7",
    "fg_dim": "#637A91",
    "comment": "#637A91",
    "docstring": "#7ABFA0",
    "badge_fg": "#FFFFFF",
    "ansi_black": "#0C1017",
    "ansi_white": "#E6EDF5",
    "red_star": "#E57368",
    "orange_blend": "#E09F67",
    "yellow_star": "#DEC16E",
    "green_star": "#6BC48D",
    "teal_blend": "#68BFC4",
    "blue_star": "#78ADE8",
    "blue_accent": "#3B82F6",
    "prop_blue": "#94BBE3",
    "purple_blend": "#B094E0",
}

PRISM_RAINBOW_LIGHT = {
    "pure_white_canvas": True,
    "gradient_stops": [
        "#F9F3DF",
        "#EAF7EE",
        "#EBF6F8",
        "#ECF3FC",
        "#FAF0EE",
    ],
    "line_num": "#6E859C",
    "selection": "#3B82F622",
    "selection_inactive": "#3B82F612",
    "selection_highlight": "#60A5FA1E",
    "word_highlight": "#34A85318",
    "word_highlight_strong": "#4285F422",
    "find_match": "#FBBC0440",
    "find_match_highlight": "#34A85320",
    "scrollbar": "#3B82F626",
    "scrollbar_hover": "#2563EB45",
    "fg": "#14202E",
    "fg_muted": "#3F556B",
    "fg_dim": "#6E859C",
    "comment": "#6E859C",
    "docstring": "#266644",
    "badge_fg": "#FFFFFF",
    "ansi_black": "#14202E",
    "ansi_white": "#F2F6FA",
    "red_star": "#A8322B",
    "orange_blend": "#8F4F1A",
    "yellow_star": "#7D5914",
    "green_star": "#1D683B",
    "teal_blend": "#1A6473",
    "blue_star": "#1B5299",
    "blue_accent": "#2563EB",
    "prop_blue": "#2B4F78",
    "purple_blend": "#5E358C",
}

# ===========================================================================
# ACCESSIBILITY & OLED THEMES
# ===========================================================================

# True black, for OLED screens. Thin borders replace the usual background steps.
MIDNIGHT = {
    **PRISM_RAINBOW_DARK,
    "gradient_stops": ["#000000"] * 4,
    "ansi_black": "#0B0E14",
}
MIDNIGHT_RAISED = "#0B0E14"
MIDNIGHT_LINE = "#1C222E"
MIDNIGHT_OVERRIDES = {
    **{
        key: MIDNIGHT_RAISED
        for key in (
            "editorWidget.background",
            "editorSuggestWidget.background",
            "editorHoverWidget.background",
            "input.background",
            "dropdown.background",
            "peekViewResult.background",
            "peekViewTitle.background",
            "list.hoverBackground",
            "tab.hoverBackground",
            "commandCenter.background",
        )
    },
    **{
        key: MIDNIGHT_LINE
        for key in (
            "sideBar.border",
            "panel.border",
            "editorGroup.border",
            "editorGroupHeader.tabsBorder",
            "activityBar.border",
            "statusBar.border",
            "titleBar.border",
            "commandCenter.border",
        )
    },
}

# Every text color reaches 7:1 (WCAG AAA) and every region is outlined.
HIGH_CONTRAST_DARK = {
    "high_contrast": True,
    "gradient_stops": ["#000000"] * 4,
    "outline": "#7D9CC6",
    "outline_active": "#FBBC04",
    "line_num": "#B4C0CE",
    "selection": "#3B82F680",
    "selection_inactive": "#3B82F650",
    "selection_highlight": "#60A5FA40",
    "word_highlight": "#34A85340",
    "word_highlight_strong": "#4285F450",
    "find_match": "#FBBC0466",
    "find_match_highlight": "#34A85350",
    "scrollbar": "#8AB4F866",
    "scrollbar_hover": "#8AB4F899",
    "fg": "#FFFFFF",
    "fg_muted": "#D6DEE8",
    "fg_dim": "#B4C0CE",
    "comment": "#B4C0CE",
    "docstring": "#A8E6C1",
    "badge_fg": "#000000",
    "ansi_black": "#000000",
    "ansi_white": "#FFFFFF",
    "red_star": "#FF9C91",
    "orange_blend": "#FFB878",
    "yellow_star": "#FFD866",
    "green_star": "#7EE2A0",
    "teal_blend": "#7FDDE4",
    "blue_star": "#9CC9FF",
    "blue_accent": "#8AB4F8",
    "prop_blue": "#BFDCFF",
    "purple_blend": "#D0B4FF",
}

HIGH_CONTRAST_LIGHT = {
    "high_contrast": True,
    "gradient_stops": ["#FFFFFF"] * 4,
    "outline": "#4A5E78",
    "outline_active": "#A33B00",
    "line_num": "#3D4A5A",
    "selection": "#3B82F650",
    "selection_inactive": "#3B82F630",
    "selection_highlight": "#60A5FA38",
    "word_highlight": "#34A85330",
    "word_highlight_strong": "#4285F440",
    "find_match": "#FBBC0480",
    "find_match_highlight": "#34A85340",
    "scrollbar": "#0B4FB355",
    "scrollbar_hover": "#0B4FB388",
    "fg": "#000000",
    "fg_muted": "#2B3644",
    "fg_dim": "#3D4A5A",
    "comment": "#3D4A5A",
    "docstring": "#0B5128",
    "badge_fg": "#FFFFFF",
    "ansi_black": "#000000",
    "ansi_white": "#5A6675",
    "red_star": "#8A1C15",
    "orange_blend": "#6F3A08",
    "yellow_star": "#5C4300",
    "green_star": "#0B5128",
    "teal_blend": "#0B4A57",
    "blue_star": "#0B3F86",
    "blue_accent": "#0B4FB3",
    "prop_blue": "#1F3F66",
    "purple_blend": "#4B2480",
    "status": {
        "error": "#8A1C15",
        "removed": "#B91C1C",
        "removed_text": "#8A1C15",
        "added": "#15703A",
        "added_text": "#0B5128",
        "modified": "#0B4FB3",
    },
}

# Code colors were solved to stay apart under simulated protanopia and deuteranopia (see
# test/themes.test.js). Added and removed are blue and orange, never green and red.
COLORBLIND_DARK = {
    "gradient_stops": ["#0C1118", "#0F151E", "#121924", "#151D29"],
    "line_num": "#64758A",
    "selection": "#56B4E93D",
    "selection_inactive": "#56B4E922",
    "selection_highlight": "#56B4E928",
    "word_highlight": "#56B4E922",
    "word_highlight_strong": "#56B4E930",
    "find_match": "#F0E44248",
    "find_match_highlight": "#F0E4422A",
    "scrollbar": "#56B4E92C",
    "scrollbar_hover": "#56B4E950",
    "fg": "#E8EEF5",
    "fg_muted": "#A7B6C7",
    "fg_dim": "#7F90A4",
    "comment": "#7F90A4",
    "docstring": "#9FB3C8",
    "badge_fg": "#FFFFFF",
    "ansi_black": "#0C1118",
    "ansi_white": "#E8EEF5",
    "red_star": "#DE7910",
    "orange_blend": "#C2CCD8",
    "yellow_star": "#98C3B3",
    "green_star": "#E8D23E",
    "teal_blend": "#5FC9D8",
    "blue_star": "#559DFE",
    "blue_accent": "#56B4E9",
    "prop_blue": "#B5D8F5",
    "purple_blend": "#F9B5FF",
    "ansi_red": "#F0784A",
    "ansi_bright_red": "#FF9A6E",
    "ansi_green": "#3FBF9F",
    "ansi_bright_green": "#7FDCC4",
    "ansi_yellow": "#E8D23E",
    "ansi_bright_yellow": "#FFF6B0",
    "status": {
        "error": "#FF9A6E",
        "removed": "#F0883E",
        "removed_text": "#F5A266",
        "removed_fill": "#F0883E",
        "added": "#58A6FF",
        "added_text": "#79B8FF",
        "added_fill": "#388BFD",
        "modified": "#F0E68C",
    },
}

COLORBLIND_LIGHT = {
    "gradient_stops": ["#E7EFF7", "#EFF4FA", "#F7FAFD", "#FFFFFF"],
    "line_num": "#74859A",
    "selection": "#0072B226",
    "selection_inactive": "#0072B214",
    "selection_highlight": "#0072B220",
    "word_highlight": "#0072B218",
    "word_highlight_strong": "#0072B226",
    "find_match": "#E69F0055",
    "find_match_highlight": "#E69F0030",
    "scrollbar": "#0072B238",
    "scrollbar_hover": "#0072B258",
    "fg": "#16202C",
    "fg_muted": "#435365",
    "fg_dim": "#5F6F82",
    "comment": "#5F6F82",
    "docstring": "#4F6275",
    "badge_fg": "#FFFFFF",
    "ansi_black": "#16202C",
    "ansi_white": "#E7EFF7",
    "red_star": "#BC4809",
    "orange_blend": "#4A5668",
    "yellow_star": "#0F3BB7",
    "green_star": "#453A05",
    "teal_blend": "#006D80",
    "blue_star": "#376CD0",
    "blue_accent": "#0072B2",
    "prop_blue": "#1F4E79",
    "purple_blend": "#771879",
    "ansi_red": "#A24112",
    "ansi_bright_red": "#721405",
    "ansi_green": "#00705A",
    "ansi_bright_green": "#00705A",
    "ansi_yellow": "#513803",
    "ansi_bright_yellow": "#7A5608",
    "status": {
        "error": "#A33B00",
        "removed": "#C25A00",
        "removed_text": "#A84A00",
        "removed_fill": "#E07A1F",
        "added": "#0969DA",
        "added_text": "#0055B3",
        "added_fill": "#1F75E0",
        "modified": "#8F7600",
    },
}


def colorblind_git_overrides(modified: str, added: str) -> dict:
    """File colors in the Explorer: changed files must not share a hue with added ones."""
    return {
        "gitDecoration.modifiedResourceForeground": modified,
        "gitDecoration.untrackedResourceForeground": added,
    }


# Light + dark pairs generated from the 4-color palettes of the same name in the Studio.
PALETTE_THEMES = {
    "Graphite": ["#52525B", "#71717A", "#A1A1AA", "#D4D4D8"],
    "Terracotta": ["#9C4A2F", "#C97B5A", "#E0B08A", "#6F7F6A"],
    "Moss": ["#4F6B2E", "#8A9A4B", "#C2B280", "#5B7F6B"],
    "Fog": ["#5E7A94", "#8CA3B5", "#B7A6B8", "#8FAE9F"],
    "Ume": ["#7B4B6A", "#B88A9E", "#8A8FA8", "#D8B4A0"],
    "Meadow": ["#4D7C0F", "#84CC16", "#FDE68A", "#22A355"],
    "Peony": ["#B5657A", "#E3A6B0", "#EBCDB4", "#A98BB0"],
    "Apricot": ["#C27A4A", "#E8B184", "#F0D6A0", "#D4929A"],
    "Dawn": ["#566A9E", "#9AA3CC", "#D8AFC0", "#EBC7A4"],
    "Wisteria": ["#7468A6", "#A99BD0", "#D3B6D6", "#8FA9CC"],
    "Seafoam": ["#3F8580", "#86BFB2", "#D3DDB4", "#7FA8C4"],
    "Linen": ["#8C7558", "#B8A183", "#DCCBAE", "#A0A68C"],
}

THEMES_MANIFEST = [
    {
        "label": "Gradient — Light",
        "uiTheme": "vs",
        "file": "prism-rainbow-light-color-theme.json",
        "palette": PRISM_RAINBOW_LIGHT,
        "type": "light",
    },
    {
        "label": "Gradient — Dark",
        "uiTheme": "vs-dark",
        "file": "prism-rainbow-dark-color-theme.json",
        "palette": PRISM_RAINBOW_DARK,
        "type": "dark",
    },
    {
        "label": "Gradient — Glacier Light",
        "uiTheme": "vs",
        "file": "pure-blue-light-color-theme.json",
        "palette": PURE_BLUE_LIGHT,
        "type": "light",
    },
    {
        "label": "Gradient — Glacier Dark",
        "uiTheme": "vs-dark",
        "file": "pure-blue-dark-color-theme.json",
        "palette": PURE_BLUE_DARK,
        "type": "dark",
    },
    {
        "label": "Gradient — Matcha Light",
        "uiTheme": "vs",
        "file": "pure-green-light-color-theme.json",
        "palette": PURE_GREEN_LIGHT,
        "type": "light",
    },
    {
        "label": "Gradient — Pine Dark",
        "uiTheme": "vs-dark",
        "file": "pure-green-dark-color-theme.json",
        "palette": PURE_GREEN_DARK,
        "type": "dark",
    },
    {
        "label": "Gradient — Rose Light",
        "uiTheme": "vs",
        "file": "pure-pink-light-color-theme.json",
        "palette": PURE_PINK_LIGHT,
        "type": "light",
    },
    {
        "label": "Gradient — Berry Dark",
        "uiTheme": "vs-dark",
        "file": "pure-pink-dark-color-theme.json",
        "palette": PURE_PINK_DARK,
        "type": "dark",
    },
    {
        "label": "Gradient — Cream Light",
        "uiTheme": "vs",
        "file": "pure-yellow-light-color-theme.json",
        "palette": PURE_YELLOW_LIGHT,
        "type": "light",
    },
    {
        "label": "Gradient — Espresso Dark",
        "uiTheme": "vs-dark",
        "file": "pure-yellow-dark-color-theme.json",
        "palette": PURE_YELLOW_DARK,
        "type": "dark",
    },
    {
        "label": "Gradient — Iris Light",
        "uiTheme": "vs",
        "file": "pure-purple-light-color-theme.json",
        "palette": PURE_PURPLE_LIGHT,
        "type": "light",
    },
    {
        "label": "Gradient — Plum Dark",
        "uiTheme": "vs-dark",
        "file": "pure-purple-dark-color-theme.json",
        "palette": PURE_PURPLE_DARK,
        "type": "dark",
    },
]

for _name, _stops in PALETTE_THEMES.items():
    for _mode, _ui in (("light", "vs"), ("dark", "vs-dark")):
        THEMES_MANIFEST.append(
            {
                "label": f"Gradient — {_name} {_mode.title()}",
                "uiTheme": _ui,
                "file": f"{_name.lower()}-{_mode}-color-theme.json",
                "stops": _stops,
                "type": _mode,
            }
        )

THEMES_MANIFEST += [
    {
        "label": "Gradient — Midnight",
        "uiTheme": "vs-dark",
        "file": "midnight-color-theme.json",
        "palette": MIDNIGHT,
        "overrides": MIDNIGHT_OVERRIDES,
        "type": "dark",
    },
    {
        "label": "Gradient — Colorblind Light",
        "uiTheme": "vs",
        "file": "colorblind-light-color-theme.json",
        "palette": COLORBLIND_LIGHT,
        "overrides": colorblind_git_overrides("#7A6400", "#0055B3"),
        "type": "light",
    },
    {
        "label": "Gradient — Colorblind Dark",
        "uiTheme": "vs-dark",
        "file": "colorblind-dark-color-theme.json",
        "palette": COLORBLIND_DARK,
        "overrides": colorblind_git_overrides("#F0E68C", "#79B8FF"),
        "type": "dark",
    },
    {
        "label": "Gradient — High Contrast Light",
        "uiTheme": "hc-light",
        "file": "high-contrast-light-color-theme.json",
        "palette": HIGH_CONTRAST_LIGHT,
        "type": "light",
    },
    {
        "label": "Gradient — High Contrast Dark",
        "uiTheme": "hc-black",
        "file": "high-contrast-dark-color-theme.json",
        "palette": HIGH_CONTRAST_DARK,
        "type": "dark",
    },
]


def get_all_themes_manifest() -> list[dict]:
    manifest = list(THEMES_MANIFEST)
    if CUSTOM_THEMES_JSON.exists():
        try:
            custom_items = json.loads(CUSTOM_THEMES_JSON.read_text(encoding="utf-8"))
            existing_files = {m["file"] for m in manifest}
            for item in custom_items:
                if item["file"] in existing_files:
                    manifest = [m if m["file"] != item["file"] else item for m in manifest]
                else:
                    manifest.append(item)
        except Exception as exc:
            print(f"[WARN] Could not load {CUSTOM_THEMES_JSON}: {exc}")
    return manifest


def build_package_json(manifest: list[dict]) -> dict:
    existing = json.loads(PACKAGE_JSON_PATH.read_text(encoding="utf-8")) if PACKAGE_JSON_PATH.exists() else {}
    existing["version"] = EXT_VERSION
    contributes = existing.setdefault("contributes", {})
    contributes["themes"] = [
        {
            "label": item["label"],
            "uiTheme": item["uiTheme"],
            "path": f"./themes/{item['file']}",
        }
        for item in manifest
    ]
    return existing


def preview_card(theme: dict, ui_theme: str) -> str:
    """One small editor window, drawn with the colors the theme really uses."""
    c = {key: value[:7] for key, value in theme["colors"].items()}
    code = theme["semanticTokenColors"]
    comment = next(t for t in theme["tokenColors"] if "comment" in t["scope"])["settings"]["foreground"]
    high_contrast = ui_theme.startswith("hc")
    kind = "High contrast" if high_contrast else theme["type"].title()
    faint = "rgba(15,23,42,0.10)" if theme["type"] == "light" else "rgba(255,255,255,0.10)"
    line = f"1px solid {c['contrastBorder'] if high_contrast else faint}"
    edge, side, canvas = c["titleBar.activeBackground"], c["sideBar.background"], c["editor.background"]
    fg, muted = c["editor.foreground"], c["descriptionForeground"]

    def span(role: str, text: str) -> str:
        return f'<span style="color:{code[role]}">{html.escape(text)}</span>'

    return f"""    <div class="win" style="background:{canvas};color:{fg};border:{line}">
      <div class="w-title" style="background:linear-gradient(90deg,{edge},{side});border-bottom:{line}">
        <div class="dots"><span class="d r"></span><span class="d y"></span><span class="d g"></span></div>
        <div class="w-name">{html.escape(theme["name"])}</div>
        <div class="w-badge" style="background:{c['button.background']};color:{c['button.foreground']}">{kind}</div>
      </div>
      <div class="w-body">
        <div class="w-side" style="background:linear-gradient(180deg,{edge},{side},{canvas});border-right:{line}">
          <div class="s-hdr" style="color:{muted}">EXPLORER</div>
          <div class="s-item" style="background:{c['list.activeSelectionBackground']};color:{c['list.activeSelectionForeground']}">palette.py</div>
          <div class="s-item" style="color:{c['gitDecoration.modifiedResourceForeground']}">colors.ts</div>
          <div class="s-item" style="color:{c['gitDecoration.untrackedResourceForeground']}">render.rs</div>
        </div>
        <div class="w-ed" style="background:linear-gradient(135deg,{side} 0%,{canvas} 65%)">
          <div class="w-tabs" style="background:{side};border-bottom:{line}">
            <div class="w-tab" style="background:{canvas};color:{fg};border-top:2px solid {c['focusBorder']}">palette.py</div>
            <div class="w-tab" style="color:{muted}">render.rs</div>
          </div>
          <div class="w-code">
            <div style="color:{comment};font-style:italic"># Blend two colors</div>
            <div>{span("keyword", "class")} {span("class", "Palette")}:</div>
            <div>&nbsp;&nbsp;{span("keyword", "def")} {span("function", "mix")}({span("parameter", "self")}, {span("parameter", "ratio")}={span("number", "0.5")}):</div>
            <div>&nbsp;&nbsp;&nbsp;&nbsp;{span("keyword", "return")} self.{span("property", "name")} + {span("string", '"soft"')}</div>
          </div>
          <div class="w-term" style="border-top:{line}">
            <span style="color:{c['terminal.ansiGreen']}">✓ 3 passed</span> <span style="color:{c['terminal.ansiRed']}">✗ 1 failed</span>
          </div>
        </div>
      </div>
      <div class="w-status" style="background:linear-gradient(90deg,{edge},{side});border-top:{line};color:{c['statusBar.foreground']}">
        <span>main*</span>
        <span>{edge} → {canvas}</span>
      </div>
    </div>
"""


def build_preview(manifest: list[dict], themes: list[dict]) -> str:
    """Refresh the theme cards in theme_preview.html, leaving the rest of the page alone."""
    page = PREVIEW_HTML.read_text(encoding="utf-8")
    head, rest = page.split("<!-- themes:start (written by build_themes.py) -->\n")
    _, tail = rest.split("<!-- themes:end -->")
    cards = "".join(preview_card(theme, item["uiTheme"]) for item, theme in zip(manifest, themes))
    return f"{head}<!-- themes:start (written by build_themes.py) -->\n{cards}<!-- themes:end -->{tail}"


def register_extension(ext_id: str, folder_name: str, ext_path: Path, version: str = EXT_VERSION):
    if not VSCODE_EXT_JSON.exists():
        return
    try:
        ext_list = json.loads(VSCODE_EXT_JSON.read_text(encoding="utf-8"))
        ext_list = [e for e in ext_list if e.get("identifier", {}).get("id") != ext_id]
        ext_list.append({
            "identifier": {"id": ext_id},
            "version": version,
            "location": {
                "$mid": 1,
                "path": str(ext_path),
                "scheme": "file",
            },
            "relativeLocation": folder_name,
        })
        VSCODE_EXT_JSON.write_text(json.dumps(ext_list, indent=2), encoding="utf-8")
    except Exception as exc:
        print(f"[WARN] Could not update extensions.json: {exc}")


def main(install: bool = True):
    manifest = get_all_themes_manifest()
    pkg_json = build_package_json(manifest)
    themes = render_themes(manifest)
    built_themes = {item["file"]: theme for item, theme in zip(manifest, themes)}
    preview = build_preview(manifest, themes)

    # Write to REPO_DIR and, unless --no-install was given, the installed extension folder
    for target_root in [REPO_DIR, EXT_DIR] if install else [REPO_DIR]:
        if target_root == REPO_DIR or target_root.exists():
            t_dir = target_root / "themes"
            t_dir.mkdir(parents=True, exist_ok=True)
            (target_root / "package.json").write_text(json.dumps(pkg_json, indent=2) + "\n", encoding="utf-8")
            (target_root / PREVIEW_HTML.name).write_text(preview, encoding="utf-8")
            for filename, theme_obj in built_themes.items():
                (t_dir / filename).write_text(json.dumps(theme_obj, indent=2) + "\n", encoding="utf-8")

    if not install:
        print(f"[OK] Built {len(built_themes)} themes in {REPO_DIR.name}.")
        return

    register_extension(
        "iamqazolp.vscode-gradient-themes",
        f"iamqazolp.vscode-gradient-themes-{EXT_VERSION}",
        EXT_DIR,
        EXT_VERSION,
    )

    print(f"[OK] Built {len(built_themes)} themes across {REPO_DIR.name} and {EXT_DIR.name}.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Build the color themes.")
    parser.add_argument(
        "--no-install",
        action="store_true",
        help="Only write to this repository; leave the installed extension alone.",
    )
    main(install=not parser.parse_args().no_install)
