/**
 * A plugin's name as the marketplace lists it: lowercase letters, digits and
 * hyphens, starting with a letter, at most 40 characters (the server's
 * `marketplace::valid_id`). A link naming anything else is refused.
 */
export function isPluginId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(value)
}
