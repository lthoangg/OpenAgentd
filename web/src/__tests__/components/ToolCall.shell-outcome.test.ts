/**
 * The status line a `shell` result opens with, and the exit code it carries.
 * The table is the one the server's parser reads
 * (`shell_exit_code` in appv3/crates/db/src/api.rs): the collapsed row must
 * say the same code live, from the metadata, and after its result is
 * fetched, from the text.
 */
import { describe, it, expect } from "bun:test"
import { parseShellOutcome } from "@/components/ToolCall/summary"

const TABLE: Array<[string, number | null]> = [
  ["[Failed — exit code 3]", 3],
  ["[Failed — exit code 3]\n\nboom", 3],
  ["[Failed — exit code 137 (SIGKILL)]", 137],
  ["[Failed — exit  3]", 3],
  ["[Failed — exit code -1]", -1],
  ["[Failed — exitcode 3]", null],
  ["[Failed — killed]", null],
  ["[Failed]", null],
  ["  [Failed — exit code 3]", 3],
  ["\n[Failed — exit code 3]", null],
  ["[Timed out after 30s]", null],
  ["boom with no status line", null],
]

describe("the shell status line's exit code", () => {
  it("reads the same codes as the server's parser, on one table", () => {
    for (const [input, expected] of TABLE) {
      expect(parseShellOutcome(input)?.exitCode ?? null).toBe(expected)
    }
  })

  it("reads a success as the code its row treats as none", () => {
    // The row shows no code for 0 (its time instead); the server sends none.
    expect(parseShellOutcome("[Succeeded]\n\nall green")?.exitCode).toBe(0)
  })
})
