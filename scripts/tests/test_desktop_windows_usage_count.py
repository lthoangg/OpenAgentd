"""The Windows MSI shows the usage count's page, with a box to turn it off.

SignPath Foundation, which signs the MSI, asks that software sending data
the user did not ask for describe it in a privacy policy, show the policy
during installation, and offer an installation option to turn it off.
"""

from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TAURI = ROOT / "desktop" / "src-tauri"
FRAGMENT = TAURI / "windows" / "usage-count.wxs"
NS = {"w": "http://schemas.microsoft.com/wix/2006/wi"}


def _wix() -> dict:
    return json.loads((TAURI / "tauri.conf.json").read_text())["bundle"]["windows"]["wix"]


def _root() -> ET.Element:
    return ET.parse(FRAGMENT).getroot()


def test_the_msi_includes_the_usage_count_page() -> None:
    wix = _wix()
    assert "windows/usage-count.wxs" in wix["fragmentPaths"]
    assert "UsageCountChoice" in wix["componentGroupRefs"]


def test_the_fragment_uses_no_main_wxs_preprocessor_variables() -> None:
    # candle compiles fragments on their own (see test_desktop_windows_firewall.py).
    assert "$(var." not in FRAGMENT.read_text().split("-->", 1)[1]


def test_the_box_is_ticked_by_default_and_unticked_writes_the_off_value() -> None:
    root = _root()
    prop = root.find(".//w:Property[@Id='USAGE_COUNT']", NS)
    assert prop is not None and prop.get("Value") == "1" and prop.get("Secure") == "yes"
    box = root.find(".//w:Control[@Type='CheckBox']", NS)
    assert box is not None and box.get("Property") == "USAGE_COUNT"
    component = root.find(".//w:ComponentGroup[@Id='UsageCountChoice']/w:Component", NS)
    assert component is not None
    condition = component.find("w:Condition", NS)
    assert condition is not None and condition.text == "NOT USAGE_COUNT"
    value = component.find("w:RegistryValue", NS)
    assert value is not None
    assert (value.get("Root"), value.get("Key"), value.get("Name"), value.get("Value")) == (
        "HKLM",
        r"Software\OpenAgentd\Installer",
        "UsageCountOff",
        "1",
    )


def test_the_server_reads_the_same_value() -> None:
    source = (ROOT / "appv3" / "crates" / "api" / "src" / "usage_count.rs").read_text()
    assert r'r"HKLM\Software\OpenAgentd\Installer", "/v", "UsageCountOff"' in source


def test_the_page_names_what_is_sent_and_links_the_policy() -> None:
    root = _root()
    body = root.find(".//w:Control[@Id='Body']", NS)
    assert body is not None
    text = body.get("Text") or ""
    for word in ("install ID", "version", "never sends your sessions", "Settings, About"):
        assert word in text, word
    assert not re.search("[\u2013\u2014]", FRAGMENT.read_text())
    link = root.find(".//w:Control[@Type='Hyperlink']", NS)
    assert link is not None and "https://openagentd.dev/privacy/#usage-count" in (link.get("Text") or "")


def test_welcome_leads_to_the_page_and_the_folder_page_leads_back() -> None:
    publishes = {
        (p.get("Dialog"), p.get("Control")): p.get("Value") for p in _root().findall(".//w:UI/w:Publish", NS)
    }
    assert publishes[("WelcomeDlg", "Next")] == "UsageCountDlg"
    assert publishes[("UsageCountDlg", "Next")] == "InstallDirDlg"
    assert publishes[("UsageCountDlg", "Back")] == "WelcomeDlg"
    assert publishes[("InstallDirDlg", "Back")] == "UsageCountDlg"
