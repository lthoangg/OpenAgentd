use appv3_jsplugin::{plugin_files, Callback, JsPlugin, Limits, LoadOptions, Mode, Target};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn write(dir: &std::path::Path, name: &str, src: &str) -> std::path::PathBuf {
    let p = dir.join(name);
    std::fs::write(&p, src).unwrap();
    p
}

const DEMO: &str = r#"
import { sleep, crypto, base64, url, pyJsonDumps, pyRepr, HttpError, ValueError, subprocess, listen, fetch, parseIsoTimestamp } from "openagentd";
import { shout } from "./_util.ts";

interface Ctx { n: number }
let calls = 0;

export const provider = {
  id: "demo",
  label: "Demo",
  kind: "oauth" as const,
  modelRegistryAliases: { a: "b:c" },
  async build(ctx: Ctx) {
    const base = ctx.n;
    return {
      base: "http",
      tag: shout("x"),
      async bump(k: number) { await sleep(5); calls += k; return base + calls; },
      fail() { throw new HttpError(429, "slow down", { body: "{}" }); },
      bad() { throw new ValueError("missing creds"); },
    };
  },
  async login(emit: (e: string, d: any) => void) { emit("started", { message: "hi" }); emit("success", { n: 1 }); },
};

export function helpers() {
  const pk = base64.encode(crypto.sha256("abc"), { url: true });
  return {
    pk,
    hex: crypto.sha256Hex("abc"),
    form: url.encodeForm([["a b", "x/y~*"], ["s", "é"]]),
    q: url.parseQuery("code=a%20b&state=x+y&empty=&code=2"),
    query: url.queryOf("https://x/cb?code=1&state=2#frag"),
    dumps: pyJsonDumps({ a: [1, "é"], b: null }),
    repr: pyRepr("it's"),
    ts: parseIsoTimestamp("2026-01-01T00:00:00Z"),
    uuid: crypto.uuid7().length,
  };
}

export async function mutate(input: any, output: any) { output.args.command = "rtk " + output.args.command; }

export async function shell() {
  const r = await subprocess.run("sh", ["-c", "echo hi; echo err 1>&2; exit 3"]);
  const t = await subprocess.run("sleep", ["5"], { timeoutMs: 50 });
  return { r, timedOut: t.timedOut };
}

export async function roundtrip() {
  const srv = await listen({ port: 0 });
  // The fetch below builds the HTTP client first, slow under a loaded suite.
  const got = srv.accept(60000);
  const resp = fetch(`http://127.0.0.1:${srv.port}/cb?code=1&state=s`);
  const req = await got;
  await req!.respond(200, "OK", { headers: { "Content-Type": "text/plain" }, body: "done" });
  const r = await resp;
  srv.close();
  return { path: req!.path, query: req!.query, status: r.status, body: await r.text(), ct: r.headers.get("content-type") };
}

export async function netfail() {
  // Windows retries a refused SYN for about 2 s; the timeout must outlast that.
  try { await fetch("http://127.0.0.1:1/", { timeout: 10000 }); return "no error"; } catch (e: any) { return [e.name, e.kind, e.connect]; }
}
"#;

fn setup() -> (tempfile::TempDir, Arc<JsPlugin>) {
    let d = tempfile::tempdir().unwrap();
    write(d.path(), "_util.ts", "export const shout = (s: string): string => s.toUpperCase() + '!';\n");
    // Windows has no `sh`/`sleep`; same behaviour through cmd.exe.
    let demo = if cfg!(windows) {
        DEMO.replace(r#"subprocess.run("sh", ["-c", "echo hi; echo err 1>&2; exit 3"])"#, r#"subprocess.run("cmd", ["/d", "/c", "echo hi& >&2 echo err& exit 3"])"#)
            .replace(r#"subprocess.run("sleep", ["5"]"#, r#"subprocess.run("ping", ["-n", "6", "127.0.0.1"]"#)
    } else {
        DEMO.to_string()
    };
    let p = write(d.path(), "demo.ts", &demo);
    let plugin = JsPlugin::load(&p).unwrap();
    (d, plugin)
}

#[test]
fn discovery_skips_helpers_and_declarations() {
    let d = tempfile::tempdir().unwrap();
    for n in ["b.ts", "a.js", "_h.ts", "types.d.ts", "x.py", ".hidden.ts"] {
        write(d.path(), n, "");
    }
    let names: Vec<String> = plugin_files(&[d.path().to_path_buf(), d.path().to_path_buf()]).iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).collect();
    assert_eq!(names, ["a.js", "b.ts"]);
}

#[test]
fn describe_and_keep_handles() {
    let (_d, p) = setup();
    assert_eq!(p.describe["provider"]["id"], "demo");
    assert_eq!(p.describe["provider"]["modelRegistryAliases"], json!({"a": "b:c"}));
    let methods: Vec<&str> = p.describe["providerMethods"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
    assert!(methods.contains(&"build") && methods.contains(&"login"));
    let r = p.call_blocking(&Target::export("provider"), "build", &[json!({"n": 100})], Mode::Keep).unwrap();
    assert_eq!(r.value["base"], "http");
    assert_eq!(r.value["tag"], "X!");
    assert!(r.methods.contains(&"bump".to_string()));
    let h = Target::Handle(r.handle.unwrap());
    assert_eq!(p.call_blocking(&h, "bump", &[json!(2)], Mode::Value).unwrap().value, json!(102));
    let e = p.call_blocking(&h, "fail", &[], Mode::Value).unwrap_err();
    assert_eq!((e.name.as_str(), e.message.as_str()), ("HttpError", "slow down"));
    assert_eq!(e.props["kind"], "http");
    assert_eq!(e.props["status"], 429);
    assert_eq!(e.props["body"], "{}");
    assert_eq!(p.call_blocking(&h, "bad", &[], Mode::Value).unwrap_err().props["kind"], "invalid");
    p.release(r.handle.unwrap());
    let gone = p.call_blocking(&h, "bump", &[json!(1)], Mode::Value).unwrap_err();
    assert!(gone.message.contains("released"), "{}", gone.message);
}

#[tokio::test(flavor = "multi_thread")]
async fn concurrent_calls_interleave() {
    let (_d, p) = setup();
    let r = p.call(&Target::export("provider"), "build", &[json!({"n": 0})], Mode::Keep).await.unwrap();
    let h = Target::Handle(r.handle.unwrap());
    let t = std::time::Instant::now();
    let one = [json!(1)];
    let futs: Vec<_> = (0..20).map(|_| p.call(&h, "bump", &one, Mode::Value)).collect();
    let out = futures_join(futs).await;
    assert!(t.elapsed() < std::time::Duration::from_millis(80), "{:?}", t.elapsed());
    let mut nums: Vec<i64> = out.into_iter().map(|r| r.unwrap().value.as_i64().unwrap()).collect();
    nums.sort();
    assert_eq!(nums, (1..=20).collect::<Vec<_>>());
}

async fn futures_join<F: std::future::Future>(v: Vec<F>) -> Vec<F::Output> {
    let mut out = vec![];
    let mut pinned: Vec<std::pin::Pin<Box<F>>> = v.into_iter().map(Box::pin).collect();
    let mut done: Vec<Option<F::Output>> = pinned.iter().map(|_| None).collect();
    std::future::poll_fn(|cx| {
        let mut all = true;
        for (i, f) in pinned.iter_mut().enumerate() {
            if done[i].is_none() {
                match f.as_mut().poll(cx) {
                    std::task::Poll::Ready(v) => done[i] = Some(v),
                    std::task::Poll::Pending => all = false,
                }
            }
        }
        if all {
            std::task::Poll::Ready(())
        } else {
            std::task::Poll::Pending
        }
    })
    .await;
    out.extend(done.into_iter().map(|v| v.unwrap()));
    out
}

#[test]
fn callbacks_reach_rust() {
    let (_d, p) = setup();
    let seen: Arc<Mutex<Vec<Value>>> = Default::default();
    let s = seen.clone();
    let cb = Callback::new(Arc::new(move |args| {
        s.lock().unwrap().push(Value::Array(args));
        Value::Null
    }));
    p.call_blocking(&Target::export("provider"), "login", &[cb.marker()], Mode::Value).unwrap();
    assert_eq!(*seen.lock().unwrap(), vec![json!(["started", {"message": "hi"}]), json!(["success", {"n": 1}])]);
}

#[test]
fn helpers_match_python_semantics() {
    let (_d, p) = setup();
    let v = p.call_blocking(&Target::export(""), "helpers", &[], Mode::Value).unwrap().value;
    assert_eq!(v["hex"], "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    assert_eq!(v["pk"], "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0");
    assert_eq!(v["form"], "a+b=x%2Fy~%2A&s=%C3%A9");
    assert_eq!(v["q"], json!({"code": ["a b", "2"], "state": ["x y"]}));
    assert_eq!(v["query"], "code=1&state=2");
    assert_eq!(v["dumps"], "{\"a\": [1, \"\\u00e9\"], \"b\": null}");
    assert_eq!(v["repr"], "\"it's\"");
    assert_eq!(v["ts"], 1767225600);
    assert_eq!(v["uuid"], 36);
}

#[test]
fn args_mode_returns_mutated_arguments() {
    let (_d, p) = setup();
    let r = p.call_blocking(&Target::export(""), "mutate", &[json!({"tool": "shell"}), json!({"args": {"command": "ls"}})], Mode::Args).unwrap();
    assert_eq!(r.args.unwrap()[1], json!({"args": {"command": "rtk ls"}}));
}

// The local HTTP calls go through `call`, not `call_blocking`: this test is
// about what a subprocess and a request return, and its first fetch builds
// the HTTP client, which on macOS reads the system's trust settings and can
// take longer than the blocking bound while the whole suite runs. That
// bound has its own test (`blocking_call_times_out_on_a_promise_that_never_settles`).
#[tokio::test(flavor = "multi_thread")]
async fn subprocess_and_local_http() {
    let (_d, p) = setup();
    let v = p.call(&Target::export(""), "shell", &[], Mode::Value).await.unwrap().value;
    let r: Value = serde_json::from_str(&v["r"].to_string().replace("\\r\\n", "\\n")).unwrap();
    assert_eq!(r, json!({"code": 3, "stdout": "hi\n", "stderr": "err\n", "timedOut": false}));
    assert_eq!(v["timedOut"], true);
    let v = p.call(&Target::export(""), "roundtrip", &[], Mode::Value).await.unwrap().value;
    assert_eq!(v, json!({"path": "/cb", "query": "code=1&state=s", "status": 200, "body": "done", "ct": "text/plain"}));
    let v = p.call(&Target::export(""), "netfail", &[], Mode::Value).await.unwrap().value;
    assert_eq!(v, json!(["NetworkError", "network", true]));
}

#[test]
fn load_errors_are_reported() {
    let d = tempfile::tempdir().unwrap();
    let p = write(d.path(), "bad.ts", "export const x: number = ;\n");
    let e = JsPlugin::load(&p).unwrap_err();
    assert!(e.contains("bad.ts:1:"), "{e}");
    let p = write(d.path(), "imp.ts", "import x from \"lodash\";\nexport const y = x;\n");
    let e = JsPlugin::load(&p).unwrap_err();
    assert!(e.contains("lodash"), "{e}");
    let p = write(d.path(), "throws.js", "throw new Error('boom');\n");
    let e = JsPlugin::load(&p).unwrap_err();
    assert_eq!(e, "boom");
}

const REGEX_DEMO: &str = r#"
import { regex } from "openagentd";

const TOKEN = regex.compile(String.raw`\b(?P<kind>sk|gh)-(\w{4,})\b`, "i");
const PEM = regex.compile(String.raw`-----BEGIN (?P<l>[A-Z ]+)-----.*?-----END (?P=l)-----`, "s");

export function run(text: string) {
  const all = TOKEN.findAll(text);
  let err = "";
  try { regex.compile("("); } catch (e: any) { err = e.name; }
  return {
    test: [TOKEN.test(text), TOKEN.test("nothing")],
    first: TOKEN.find(text),
    spans: all.map((m) => text.slice(m.index, m.end)),
    names: TOKEN.groupNames,
    subn: TOKEN.subn(text, (m) => `<${m.named.kind!.toLowerCase()}>`),
    template: TOKEN.replace(text, "[$<kind>:$2|$$]"),
    pem: PEM.subn("a -----BEGIN X KEY-----\n1\n-----END X KEY----- b", "[KEY]"),
    err,
  };
}
"#;

#[test]
fn native_regex_module() {
    let d = tempfile::tempdir().unwrap();
    let p = JsPlugin::load(&write(d.path(), "re.ts", REGEX_DEMO)).unwrap();
    // "é" and "😀" check that offsets are UTF-16 (what JS `slice` expects).
    let v = p.call_blocking(&Target::export(""), "run", &[json!("é SK-abcd 😀 gh-wxyz9 xsk-nope")], Mode::Value).unwrap().value;
    assert_eq!(v["test"], json!([true, false]));
    assert_eq!(v["first"], json!({"text": "SK-abcd", "index": 2, "end": 9, "groups": ["SK", "abcd"], "named": {"kind": "SK"}}));
    assert_eq!(v["spans"], json!(["SK-abcd", "gh-wxyz9"]));
    assert_eq!(v["names"], json!({"kind": 1}));
    assert_eq!(v["subn"], json!(["é <sk> 😀 <gh> xsk-nope", 2]));
    assert_eq!(v["template"], json!("é [SK:abcd|$] 😀 [gh:wxyz9|$] xsk-nope"));
    assert_eq!(v["pem"], json!(["a [KEY] b", 1]));
    assert_eq!(v["err"], json!("SyntaxError"));
}

const SPIN: &str = r#"
export function spin() { while (true) {} }
export async function spinLater() { await Promise.resolve(); while (true) {} }
export function ok() { return 1; }
export function never() { return new Promise(() => {}); }
"#;

#[tokio::test(flavor = "multi_thread")]
async fn busy_loop_in_a_call_is_interrupted() {
    let d = tempfile::tempdir().unwrap();
    // Well above the watchdog's 250 ms heartbeat, so only the spin trips it.
    let limits = Limits { busy: Duration::from_millis(400), ..Default::default() };
    let p = JsPlugin::load_with(&write(d.path(), "spin.ts", SPIN), LoadOptions { limits, ..Default::default() }).unwrap();
    for method in ["spin", "spinLater"] {
        let t = std::time::Instant::now();
        let e = p.call(&Target::export(""), method, &[], Mode::Value).await.unwrap_err();
        assert_eq!(e.name, "TimeoutError", "{method}: {e:?}");
        assert!(t.elapsed() < limits.busy * 2, "{method} took {:?}", t.elapsed());
        // The plugin's thread is usable again.
        assert_eq!(p.call(&Target::export(""), "ok", &[], Mode::Value).await.unwrap().value, json!(1));
    }
}

#[test]
fn busy_loop_at_top_level_fails_the_load() {
    let d = tempfile::tempdir().unwrap();
    let limits = Limits { busy: Duration::from_millis(400), ..Default::default() };
    let e = JsPlugin::load_with(&write(d.path(), "top.ts", "while (true) {}\nexport const x = 1;\n"), LoadOptions { limits, ..Default::default() }).unwrap_err();
    assert!(e.contains("without yielding") || e.contains("to load"), "{e}");
}

#[test]
fn blocking_call_times_out_on_a_promise_that_never_settles() {
    let d = tempfile::tempdir().unwrap();
    let limits = Limits { blocking_call: Duration::from_millis(300), ..Default::default() };
    let p = JsPlugin::load_with(&write(d.path(), "never.ts", SPIN), LoadOptions { limits, ..Default::default() }).unwrap();
    let e = p.call_blocking(&Target::export(""), "never", &[], Mode::Value).unwrap_err();
    assert_eq!(e.name, "TimeoutError");
    assert!(e.message.contains("'never' timed out after 0.3 s"), "{}", e.message);
}

const BACKGROUND: &str = r#"
let fired = false;
export function spinLater() { setTimeout(() => { while (true) {} }, 10); return 1; }
export function arm() { fired = false; setTimeout(() => { fired = true; }, 10); return 1; }
export function check() { return fired; }
"#;

#[tokio::test(flavor = "multi_thread")]
async fn timers_keep_firing_after_a_background_job_is_interrupted() {
    let d = tempfile::tempdir().unwrap();
    let limits = Limits { busy: Duration::from_millis(400), ..Default::default() };
    let p = JsPlugin::load_with(&write(d.path(), "bg.ts", BACKGROUND), LoadOptions { limits, ..Default::default() }).unwrap();
    let t = Target::export("");
    p.call(&t, "spinLater", &[], Mode::Value).await.unwrap();
    // The timer's spin is interrupted with no call running.
    tokio::time::sleep(limits.busy * 2).await;
    p.call(&t, "arm", &[], Mode::Value).await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(p.call(&t, "check", &[], Mode::Value).await.unwrap().value, json!(true));
}

#[cfg(unix)]
const SLOW_NATIVE: &str = r#"
import { fs } from "openagentd";
export function slowRead(path: string) {
  const text = fs.readText(path);
  let n = 0;
  for (let i = 0; i < 300000; i++) n += i;
  return text + n;
}
export function ok() { let n = 0; for (let i = 0; i < 1000; i++) n += i; return n; }
"#;

/// A native that blocks the plugin's thread also stops its heartbeat: the
/// time it took must not count as JavaScript that ran without yielding.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_blocking_native_is_not_counted_as_busy_javascript() {
    let d = tempfile::tempdir().unwrap();
    let fifo = d.path().join("pipe");
    assert!(std::process::Command::new("mkfifo").arg(&fifo).status().unwrap().success());
    let limits = Limits { busy: Duration::from_millis(400), ..Default::default() };
    let p = JsPlugin::load_with(&write(d.path(), "slow.ts", SLOW_NATIVE), LoadOptions { limits, ..Default::default() }).unwrap();
    // Opens the other end after the plugin has waited well past its limit.
    let writer = {
        let fifo = fifo.clone();
        std::thread::spawn(move || {
            std::thread::sleep(limits.busy * 2);
            std::fs::write(&fifo, "late").unwrap();
        })
    };
    let t = Target::export("");
    let read = p.call(&t, "slowRead", &[json!(fifo.to_string_lossy())], Mode::Value).await;
    writer.join().unwrap();
    assert_eq!(read.unwrap().value, json!("late44999850000"));
    assert_eq!(p.call(&t, "ok", &[], Mode::Value).await.unwrap().value, json!(499500));
}

const SLICED: &str = r#"
import { sleep } from "openagentd";

const work = (ms: number) => { const end = Date.now() + ms; let n = 0; while (Date.now() < end) n++; return n; };

async function sliced(totalMs: number, sliceMs: number, pause: () => Promise<void>) {
  const end = Date.now() + totalMs;
  let slices = 0;
  while (Date.now() < end) { work(sliceMs); slices++; await pause(); }
  return `done ${slices}`;
}

export default {
  tools: [
    { name: "sleep1", description: "d", input: { type: "object", properties: {} }, run: (a: any) => sliced(a.totalMs, a.sliceMs, () => sleep(1)) },
    { name: "spin_after_sleep", description: "d", input: { type: "object", properties: {} }, run: async () => { await sleep(1); while (true) {} } },
    { name: "sleep0", description: "d", input: { type: "object", properties: {} }, run: (a: any) => sliced(a.totalMs, a.sliceMs, () => sleep(0)) },
  ],
};
"#;

/// A tool that works in slices and awaits `sleep` between them runs for far longer than the busy limit,
/// alone or next to other calls, and replies.
#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::result_large_err)] // PluginError, as everywhere in this crate
async fn a_tool_that_sleeps_between_slices_of_work_outlives_the_busy_limit() {
    let d = tempfile::tempdir().unwrap();
    let limits = Limits { busy: Duration::from_millis(400), ..Default::default() };
    let p = JsPlugin::load_with(&write(d.path(), "sliced.ts", SLICED), LoadOptions { limits, ..Default::default() }).unwrap();
    let run = |name: &'static str, total: u64, slice: u64| {
        let p = p.clone();
        async move {
            let ctx = appv3_jsplugin::ToolCtx { call_id: "t".into(), ..Default::default() };
            tokio::time::timeout(Duration::from_secs(20), p.run_tool(name, json!({"totalMs": total, "sliceMs": slice}), ctx)).await
        }
    };
    // 300 ms slices leave the 250 ms ticker no turn before the script resumes.
    for (name, slice) in [("sleep1", 50), ("sleep1", 5), ("sleep0", 50), ("sleep1", 300)] {
        let r = run(name, 1500, slice).await.ok().unwrap_or_else(|| panic!("{name}/{slice} hung")).unwrap_or_else(|e| panic!("{name}/{slice}: {e:?}"));
        assert!(r.as_str().unwrap().starts_with("done "), "{r}");
    }
    let (a, b, c) = tokio::join!(run("sleep1", 1500, 50), run("sleep1", 1500, 20), run("sleep0", 1500, 50));
    for r in [a, b, c] {
        r.expect("concurrent call hung").unwrap();
    }
}

/// Code that runs without yielding after an awaited `sleep` is interrupted and reported, like code
/// that never yielded: the call does not hang.
#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::result_large_err)] // PluginError, as everywhere in this crate
async fn an_interrupt_after_an_awaited_sleep_ends_the_tool_call() {
    let d = tempfile::tempdir().unwrap();
    let limits = Limits { busy: Duration::from_millis(400), ..Default::default() };
    let p = JsPlugin::load_with(&write(d.path(), "sliced.ts", SLICED), LoadOptions { limits, ..Default::default() }).unwrap();
    for i in 0..3 {
        let ctx = appv3_jsplugin::ToolCtx { call_id: "t".into(), ..Default::default() };
        let r = tokio::time::timeout(Duration::from_secs(5), p.run_tool("spin_after_sleep", json!({}), ctx)).await.ok().unwrap_or_else(|| panic!("run {i} hung"));
        assert_eq!(r.unwrap_err().name, "TimeoutError");
    }
}
