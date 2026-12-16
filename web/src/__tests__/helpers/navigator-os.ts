/**
 * Stands in for the host OS by patching ``navigator.platform``, which
 * ``usePlatform`` reads at every render (no module mock, so other files in the
 * process are unaffected). Pair ``setNavigatorOS`` with ``restoreNavigatorOS``
 * in ``afterEach``.
 */
const PLATFORM: Record<'macos' | 'linux' | 'windows', string> = { macos: 'MacIntel', linux: 'Linux x86_64', windows: 'Win32' }

export function setNavigatorOS(os: keyof typeof PLATFORM): void {
  Object.defineProperty(navigator, 'platform', { value: PLATFORM[os], configurable: true })
}

/** Drops the instance override so the prototype's getter shows through again. */
export function restoreNavigatorOS(): void {
  delete (navigator as unknown as Record<string, unknown>).platform
}
