// Seed a finished chat straight into a sandbox's database through the db
// crate's ignored `seed_transcript` test (appv3/crates/db/tests/seed_transcript.rs).
// The cargo build takes the machine lock, like the make verify targets: an
// unlocked build in the same target folder breaks a verify that runs then.
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url))

/** Returns the new session's id. `shape` is one of the seeder's: `chat`, `huge`, `media`, `mixed`. */
export function seedChat(sandbox, { title, mark, turns, shape = "chat" }) {
  const cargo = ["cargo", "test", "-q", "--manifest-path", `${ROOT}appv3/Cargo.toml`, "-p", "appv3-db", "--test", "seed_transcript", "--", "--ignored", "--nocapture"]
  const out = execFileSync("python3", [`${ROOT}scripts/machine_lock.py`, ...cargo], {
    env: { ...process.env, OAD_SEED_DB: `${sandbox}/data/openagentd.db`, OAD_SEED_WS: `${sandbox}/code/demo`, OAD_SEED_TURNS: String(turns), OAD_SEED_TITLE: title, OAD_SEED_MARK: mark, OAD_SEED_SHAPE: shape },
    stdio: ["ignore", "pipe", "inherit"],
  }).toString()
  const id = out.match(/SEEDED id=(\S+)/)?.[1]
  if (!id) throw new Error(`seeding gave no session: ${out}`)
  return id
}
