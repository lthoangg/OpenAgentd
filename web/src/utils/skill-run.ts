/**
 * The skill a prompt ran (``/name args``): the server loaded it for the model
 * and saved its name in ``extra.skill``.
 */
export function skillRun(extra: Record<string, unknown> | undefined | null): string | null {
  const skill = extra?.skill
  if (!skill || typeof skill !== 'object') return null
  const name = (skill as { name?: unknown }).name
  return typeof name === 'string' && name ? name : null
}
