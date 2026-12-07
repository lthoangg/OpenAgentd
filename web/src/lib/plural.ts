/**
 * A count with its noun: "1 skill", "3 skills", "2 matches". `many` for an
 * irregular plural ("2 entries" from "entry"). One helper, so every count in
 * the app is written the same way.
 */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

/** "3 skills", or null for none, where "0 skills" only adds words to read. */
export function pluralOrNull(n: number | null | undefined, one: string, many = `${one}s`): string | null {
  return n ? plural(n, one, many) : null
}
