"""Contract tests for the root Windows desktop installer."""

from __future__ import annotations

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / "install.ps1"


def test_windows_installer_uses_the_official_release_msi_and_msiexec():
    """The one-command installer downloads a validated release then elevates MSI."""
    text = SCRIPT.read_text()

    assert "lthoangg/openagentd" in text
    # The releases base URL is overridable for tests; latest resolves under it.
    assert '"https://github.com/$repo/releases"' in text
    assert '"$releasesUrl/latest"' in text
    assert "OpenAgentd_${resolvedVersion}_x64_en-US.msi" in text
    assert "Invoke-WebRequest" in text
    assert "Start-Process" in text
    assert "msiexec.exe" in text
    assert "-ArgumentList" in text
    assert '`"$installerPath`"' in text


def test_windows_installer_rejects_unsafe_versions_and_cleans_up_downloads():
    """A version cannot alter the release URL or leave a downloaded MSI behind."""
    text = SCRIPT.read_text()

    assert "^[A-Za-z0-9._-]+$" in text
    assert "finally" in text
    assert "Remove-Item -LiteralPath $installerPath" in text
    assert "Unblock-File -LiteralPath $installerPath" in text


def test_windows_installer_says_what_happened_when_the_install_did_not_run():
    """A declined permission prompt and a cancelled install each get a sentence."""
    text = SCRIPT.read_text()
    start = text.index("Start-Process -FilePath")

    # Start-Process throws when the UAC prompt is declined.
    assert text.rindex("try {", 0, start) > text.index("==> Opening Windows Installer")
    assert "run the installer again and choose Yes" in text
    assert "$process.ExitCode -eq 1602" in text
    assert "the installation was cancelled" in text


def test_windows_installer_tells_arm_and_32_bit_machines_what_to_expect():
    """The MSI is x64: ARM runs it under emulation, 32-bit Windows cannot."""
    text = SCRIPT.read_text()
    desktop = text[text.index("$asset = \"OpenAgentd_${resolvedVersion}_x64_en-US.msi\"") - 700 :]

    assert '$arch -eq "ARM64"' in desktop
    assert "runs under emulation" in desktop
    assert '$arch -eq "x86"' in desktop
    assert "needs 64-bit Windows" in desktop


def test_windows_installer_does_not_pass_a_flag_start_no_longer_needs():
    assert "server start --wait" not in SCRIPT.read_text()


def test_windows_installer_checks_the_msi_against_its_checksum_before_running_it():
    text = SCRIPT.read_text(encoding="utf-8")
    desktop = text[text.index('$asset = "OpenAgentd_${resolvedVersion}_x64_en-US.msi"') :]
    assert '"$url.sha256"' in desktop
    assert desktop.index("checksum mismatch") < desktop.index("msiexec.exe")


def test_windows_cli_install_puts_the_old_programs_back_when_a_copy_fails():
    text = SCRIPT.read_text(encoding="utf-8")
    swap = text[text.index("$moved = @()") : text.index("Write-Host \"    $(& (Join-Path $dir")]
    # Every step that can fail stops the loop, and the catch restores what moved.
    assert swap.count("-ErrorAction Stop") == 2
    assert swap.index("catch {") < swap.index("Move-Item -LiteralPath $pair[1]")
    assert "previous version is still in place" in swap
