/**
 * Terminal reattach benchmark: today's raw-ring replay vs a libghostty-vt
 * mirror on the server. See README.md for what is measured and why.
 *
 *   bun run run.ts            # build vt-bench, generate corpora, run all, write results
 *   bun run run.ts --quick    # fewer timing runs
 *
 * Writes to <repo>/.openagentd/bench/terminal-vt/<timestamp>/ (git-ignored).
 */
import { $ } from 'bun'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cpus, totalmem } from 'node:os'
import { COLS, ROWS, corpora, type Corpus } from './corpus'
import { capture, compare, newTerm, track, write, type Fidelity } from './xterm-state'

/** Mirrors appv3/crates/terminal `RING_BYTES` and web `TERMINAL_GAP_NOTICE`. */
const RING_BYTES = 2 * 1024 * 1024
const GAP_NOTICE = '\x1b[2m[earlier output skipped]\x1b[0m\r\n'

const quick = process.argv.includes('--quick')
const RUNS = quick ? 3 : 7
const here = import.meta.dir
const repo = (await $`git rev-parse --show-toplevel`.cwd(here).text()).trim()
const out = join(repo, '.openagentd/bench/terminal-vt', new Date().toISOString().replace(/[:.]/g, '-'))
mkdirSync(out, { recursive: true })

console.log('building vt-bench (release)…')
await $`cargo build --release --quiet`.cwd(join(here, 'vt-bench')).env({ ...process.env, LIBGHOSTTY_VT_SYS_OPTIMIZE: 'ReleaseFast' })
const VT = join(here, 'vt-bench/target/release/vt-bench')
const dims = ['--cols', String(COLS), '--rows', String(ROWS)]

// A real stream as well: this repo's history with diffs, pinned to a commit.
function gitCorpus(): Corpus {
  const PIN = 'f2e6916b3'
  const all = Bun.spawnSync(['git', 'log', '--color=always', '-p', '-n', '600', PIN], { cwd: repo }).stdout
  // git emits bare \n; a PTY with onlcr turns it into \r\n.
  const crlf = new TextEncoder().encode(new TextDecoder().decode(all).replaceAll('\n', '\r\n'))
  const prefix = crlf.slice(0, 6 * 1024 * 1024)
  return { name: 'git-log', description: `real: git log -p --color=always -n 600 ${PIN} (6 MiB)`, prefix, suffix: crlf.slice(prefix.length, prefix.length + 64 * 1024) }
}

// Real full-screen programs, recorded through a PTY (record.py).
function recorded(): Corpus[] {
  const view = join(out, 'view.txt')
  writeFileSync(view, Bun.spawnSync(['git', 'log', '-p', '-n', '3000', 'f2e6916b3'], { cwd: repo }).stdout)
  const rec = Bun.spawnSync(['python3', join(here, 'record.py'), out, view], { stdout: 'pipe', stderr: 'inherit' })
  if (rec.exitCode !== 0) throw new Error('record.py failed')
  process.stdout.write(rec.stdout.toString())
  const load = (name: string, description: string): Corpus => ({
    name, description,
    prefix: new Uint8Array(readFileSync(join(out, `${name}.prefix.bin`))),
    suffix: new Uint8Array(readFileSync(join(out, `${name}.suffix.bin`))),
  })
  return [
    load('vim', `real: ${tool('vim --version').split('\n')[0]} -u NONE, syntax on, scrolling a 1.8M-line file`),
    load('less', `real: ${tool('less --version').split('\n')[0]} -R -N, scrolling the same file`),
  ]
}

function tool(cmd: string): string {
  return Bun.spawnSync(cmd.split(' ')).stdout.toString().trim()
}

function cat(...xs: (Uint8Array | string)[]): Uint8Array {
  const bs = xs.map((x) => (typeof x === 'string' ? new TextEncoder().encode(x) : x))
  const r = new Uint8Array(bs.reduce((n, b) => n + b.length, 0))
  let o = 0
  for (const b of bs) { r.set(b, o); o += b.length }
  return r
}

/** Feed chunks into a fresh client; return its captured state and the time the first chunk took. */
async function client(chunks: (Uint8Array | string)[], applyFirst = true) {
  const term = newTerm(COLS, ROWS)
  const t = track(term)
  let applyMs = 0
  for (const [i, c] of chunks.entries()) {
    const t0 = performance.now()
    await write(term, c)
    if (i === 0 && applyFirst) applyMs = performance.now() - t0
  }
  const state = capture(term, t)
  term.dispose()
  return { state, applyMs }
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!

interface Row {
  corpus: string
  description: string
  prefixBytes: number
  truncated: boolean
  baselineReload: Fidelity & { payloadBytes: number; applyMs: number }
  baselineReconnect: Fidelity
  spike: Fidelity & { payloadBytes: number; applyMs: number; serverFormatMs: number; alternate: boolean }
  spikeRows: Fidelity & { payloadBytes: number }
  serverFeedMBps: number
  clientParseMBps: number
  serverResidentBytes: number
}

const rows: Row[] = []
console.log('recording vim and less…')
for (const c of [...corpora(), gitCorpus(), ...recorded()]) {
  process.stdout.write(`· ${c.name} `)
  const base = join(out, c.name)
  writeFileSync(`${base}.prefix.bin`, c.prefix)
  writeFileSync(`${base}.suffix.bin`, c.suffix)
  const truncated = c.prefix.length > RING_BYTES

  // Ground truth: the client never left.
  const truth = (await client([c.prefix, c.suffix])).state

  // Today, reload: fresh xterm gets the ring (since=0), then live output.
  const ring = truncated ? [GAP_NOTICE, c.prefix.slice(-RING_BYTES)] : [c.prefix]
  const reloadPayload = cat(...ring)
  const reload = await client([reloadPayload, c.suffix])
  const reloadApply = [reload.applyMs]
  for (let i = 1; i < RUNS; i++) reloadApply.push((await client([reloadPayload])).applyMs)

  // Today, live reconnect: the client kept its state up to the drop, then
  // missed more than a ring's worth while detached.
  const dropAt = truncated ? Math.max(0, c.prefix.length - RING_BYTES - 1024 * 1024) : c.prefix.length
  const reconnect = await client([c.prefix.slice(0, dropAt), ...(truncated ? ring : [c.prefix.slice(dropAt)]), c.suffix], false)

  // Spike: the server mirror formats a restore stream; fresh client applies it.
  const runSpike = async (extra: string[]) => {
    const file = `${base}.restore${extra.length ? '-rows' : ''}.vt`
    const meta = JSON.parse(await $`${VT} restore ${base}.prefix.bin ${file} ${dims} ${extra}`.text())
    const payload = new Uint8Array(readFileSync(file))
    const first = await client([payload, c.suffix])
    const apply = [first.applyMs]
    for (let i = 1; i < RUNS; i++) apply.push((await client([payload])).applyMs)
    return { meta, payload, state: first.state, applyMs: median(apply) }
  }
  const spike = await runSpike([])
  const spikeRows = await runSpike(['--no-unwrap'])

  // Always-on cost: the server parses every byte the shell prints.
  const whole = cat(c.prefix, c.suffix)
  writeFileSync(`${base}.all.bin`, whole)
  const tp = JSON.parse(await $`${VT} throughput ${base}.all.bin ${dims} --runs ${RUNS}`.text())
  const clientMs: number[] = []
  for (let i = 0; i < RUNS; i++) clientMs.push((await client([whole])).applyMs)
  const mb = whole.length / 1048576

  rows.push({
    corpus: c.name,
    description: c.description,
    prefixBytes: c.prefix.length,
    truncated,
    baselineReload: { ...compare(truth, reload.state), payloadBytes: reloadPayload.length, applyMs: median(reloadApply) },
    baselineReconnect: compare(truth, reconnect.state),
    spike: { ...compare(truth, spike.state), payloadBytes: spike.payload.length, applyMs: spike.applyMs, serverFormatMs: spike.meta.format_ms, alternate: spike.meta.alternate },
    spikeRows: { ...compare(truth, spikeRows.state), payloadBytes: spikeRows.payload.length },
    serverFeedMBps: mb / (median(tp.runs_ms) / 1000),
    clientParseMBps: mb / (median(clientMs) / 1000),
    serverResidentBytes: tp.resident_bytes,
  })
  console.log('done')
}

// Memory with the backend's session cap (MAX_SESSIONS = 8) all busy.
const mem = JSON.parse(await $`${VT} sessions ${join(out, 'shell-log.all.bin')} 8 ${dims}`.text())

const env = {
  date: new Date().toISOString(),
  machine: `${cpus()[0]?.model} ×${cpus().length}, ${(totalmem() / 2 ** 30).toFixed(0)} GiB`,
  os: (await $`uname -srm`.text()).trim(),
  libghostty: 'vt-1.0.2 via libghostty-rs 4466c0f',
  xterm: '@xterm/headless 6.0.0 + unicode11 0.9.0',
  size: `${COLS}x${ROWS}, scrollback 5000 lines, ring ${RING_BYTES / 1048576} MiB`,
  runs: RUNS,
}
writeFileSync(join(out, 'results.json'), JSON.stringify({ env, rows, mem }, null, 2))

// ── markdown summary ────────────────────────────────────────────────────────
const kib = (n: number) => `${(n / 1024).toFixed(0)} KiB`
const fid = (f: Fidelity) => `${f.exact ? '✅' : '❌'} ${f.rowsTextOk}/${ROWS} rows, ${f.cellsAttrDiff} cell styles off${f.cursorOk ? '' : ', cursor off'}${f.bufferTypeOk ? '' : ', wrong screen'}${f.modesDiff.length ? `, modes: ${f.modesDiff.join(' ')}` : ''}`
const hist = (f: Fidelity) => `${f.historyMatched}/${f.historyTruth}`
let md = `# Terminal reattach benchmark\n\n${Object.entries(env).map(([k, v]) => `- ${k}: ${v}`).join('\n')}\n\n`
md += '## Screen after reattach + live output\n\n| corpus | today (reload) | today (reconnect) | libghostty | libghostty (row per line) |\n|---|---|---|---|---|\n'
for (const r of rows) md += `| ${r.corpus} | ${fid(r.baselineReload)} | ${fid(r.baselineReconnect)} | ${fid(r.spike)} | ${fid(r.spikeRows)} |\n`
md += '\n## History, title, cwd\n\nHistory = normal-buffer lines matching the truth from the bottom up.\n\n| corpus | history today (reload) | history libghostty | history libghostty (row per line) | title today / ghostty | cwd today / ghostty |\n|---|---|---|---|---|---|\n'
for (const r of rows) md += `| ${r.corpus} | ${hist(r.baselineReload)} | ${hist(r.spike)} | ${hist(r.spikeRows)} | ${r.baselineReload.titleOk ? '✅' : '❌'} / ${r.spike.titleOk ? '✅' : '❌'} | ${r.baselineReload.cwdOk ? '✅' : '❌'} / ${r.spike.cwdOk ? '✅' : '❌'} |\n`
md += '\n## Cost\n\n| corpus | payload today | payload ghostty | client apply today | client apply ghostty | server format | server parse | client parse (xterm) | server memory |\n|---|---|---|---|---|---|---|---|---|\n'
for (const r of rows) md += `| ${r.corpus} | ${kib(r.baselineReload.payloadBytes)} | ${kib(r.spike.payloadBytes)} | ${r.baselineReload.applyMs.toFixed(1)} ms | ${r.spike.applyMs.toFixed(1)} ms | ${r.spike.serverFormatMs.toFixed(1)} ms | ${r.serverFeedMBps.toFixed(0)} MiB/s | ${r.clientParseMBps.toFixed(0)} MiB/s | ${kib(r.serverResidentBytes)} |\n`
md += `\n8 concurrent sessions (shell-log, full scrollback): ${kib(mem.resident_bytes_total)} total, ${kib(mem.resident_bytes_each)} each; ${kib(mem.compressed_bytes_total)} total after compressing scrollback (${mem.compress_ms.toFixed(0)} ms for all 8).\n`
writeFileSync(join(out, 'results.md'), md)
console.log(`\n${md}\n→ ${out}`)
