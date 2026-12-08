//! Plugin API v2 additions for media-style tools: `ctx.files` (the calling
//! session's workspace, `permissions.workspace`), `credentials.get`
//! (`permissions.credentials`), and binary `fetch` (base64 bodies, multipart).

use appv3_jsplugin::{JsError, JsPlugin, LoadOptions, Sandbox, ToolCtx};
use appv3_plugin_host::{register_call_workspace, set_credentials_source, CallWorkspace};
use appv3_plugins::{Net, Permissions, WorkspaceAccess};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Once};

const SRC: &str = r#"
import { defineTool, fetch, credentials, base64 } from "openagentd";
const tool = (name: string, run: (a: any, ctx: any) => any) =>
  defineTool({ name, description: name, input: { type: "object", properties: {} }, run });
export default {
  tools: [
    tool("write", (a, ctx) => JSON.stringify(ctx.files.write(a.path, a.data, { encoding: a.encoding }))),
    tool("write_bytes", (a, ctx) => JSON.stringify(ctx.files.write(a.path, new Uint8Array([0, 255, 1, 128])))),
    tool("read", (a, ctx) => ctx.files.read(a.path, { encoding: a.encoding })),
    tool("exists", (a, ctx) => String(ctx.files.exists(a.path))),
    tool("cred", async (a) => JSON.stringify(await credentials.get(a.provider))),
    tool("echo_binary", async (a) => {
      const r = await fetch(a.url, { method: "POST", body: base64.decode(a.b64), binary: true });
      return `${r.headers.get("x-ctype")}|${await r.base64()}`;
    }),
    tool("echo_multipart", async (a) => {
      const r = await fetch(a.url, { multipart: [{ name: "prompt", value: "a cat" }, { name: "image[]", filename: "in.png", contentType: "image/png", base64: "AP8=" }], binary: true });
      return `${r.headers.get("x-ctype")}|${await r.base64()}`;
    }),
  ],
};
"#;

/// A workspace folder with the agent's rule: inside it, and never `secret.txt`.
struct Folder(PathBuf);

impl CallWorkspace for Folder {
    fn resolve(&self, raw: &str, _write: bool) -> Result<PathBuf, String> {
        let p = self.0.join(raw);
        let normal = p.components().all(|c| !matches!(c, std::path::Component::ParentDir));
        if !normal || raw.ends_with("secret.txt") {
            return Err(format!("Path '{raw}' is denied"));
        }
        Ok(p)
    }
    fn display(&self, resolved: &Path) -> String {
        resolved.strip_prefix(&self.0).unwrap().display().to_string()
    }
}

struct Loaded {
    dir: tempfile::TempDir,
    plugin: Arc<JsPlugin>,
}

fn load(name: &str, permissions: Permissions) -> Loaded {
    static SOURCE: Once = Once::new();
    SOURCE.call_once(|| {
        set_credentials_source(Arc::new(|p: String| {
            Box::pin(async move {
                if p == "openai" {
                    Ok(json!({"apiKey": "sk-test"}))
                } else {
                    Err(format!("no API key is saved for {p}"))
                }
            })
        }))
    });
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("bundle");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::create_dir_all(dir.path().join("ws")).unwrap();
    let entry = root.join("index.ts");
    std::fs::write(&entry, SRC).unwrap();
    let sandbox = Sandbox { plugin: name.into(), root, data_dir: dir.path().join("data"), permissions };
    let plugin = JsPlugin::load_with(&entry, LoadOptions { sandbox: Some(sandbox), ..Default::default() }).unwrap();
    Loaded { dir, plugin }
}

impl Loaded {
    fn ws(&self) -> PathBuf {
        self.dir.path().join("ws")
    }
    /// Runs `tool` as call `call` with this bundle's workspace registered for `registered_for`.
    #[allow(clippy::result_large_err)] // JsError carries name, message, stack and props
    async fn run_as(&self, call: &str, registered_for: &str, tool: &str, args: Value) -> Result<Value, JsError> {
        let _g = register_call_workspace(call, registered_for, Arc::new(Folder(self.ws())));
        self.plugin.run_tool(tool, args, ToolCtx { call_id: call.into(), ..Default::default() }).await
    }
}

fn perms(workspace: WorkspaceAccess) -> Permissions {
    Permissions { workspace, credentials: vec!["openai".into(), "codex".into()], net: Net::Hosts(vec!["127.0.0.1".into()]), ..Default::default() }
}

fn refused(e: &JsError, permission: &str, text: &str) {
    assert_eq!(e.name, "PermissionError", "{e:?}");
    if !permission.is_empty() {
        assert_eq!(e.props["permission"], permission, "{e:?}");
    }
    assert!(e.message.contains(text), "{} (wanted {text})", e.message);
}

#[tokio::test(flavor = "multi_thread")]
async fn ctx_files_write_and_read_in_the_calling_workspace() {
    let l = load("media", perms(WorkspaceAccess::Write));
    let out = l.run_as("c1", "media", "write", json!({"path": "out/cat.png", "data": "AP8B", "encoding": "base64"})).await.unwrap();
    assert_eq!(out, json!(r#"{"path":"out/cat.png","bytes":3}"#));
    assert_eq!(std::fs::read(l.ws().join("out/cat.png")).unwrap(), [0, 255, 1]);
    l.run_as("c2", "media", "write_bytes", json!({"path": "raw.bin"})).await.unwrap();
    assert_eq!(std::fs::read(l.ws().join("raw.bin")).unwrap(), [0, 255, 1, 128]);
    assert_eq!(l.run_as("c3", "media", "read", json!({"path": "raw.bin", "encoding": "base64"})).await.unwrap(), json!("AP8BgA=="));
    assert_eq!(l.run_as("c4", "media", "exists", json!({"path": "nope.png"})).await.unwrap(), json!("false"));
}

#[tokio::test(flavor = "multi_thread")]
async fn ctx_files_follow_the_permission_and_the_workspace_rules() {
    let reader = load("media", perms(WorkspaceAccess::Read));
    let e = reader.run_as("c1", "media", "write", json!({"path": "a.txt", "data": "x"})).await.unwrap_err();
    refused(&e, "workspace", "set permissions.workspace to \"write\"");
    assert!(!reader.ws().join("a.txt").exists());

    let none = load("media", Permissions::default());
    let e = none.run_as("c1", "media", "read", json!({"path": "a.txt"})).await.unwrap_err();
    refused(&e, "workspace", "set permissions.workspace to \"read\"");

    let writer = load("media", perms(WorkspaceAccess::Write));
    for bad in ["../escape.txt", "secret.txt"] {
        let e = writer.run_as("c1", "media", "write", json!({"path": bad, "data": "x"})).await.unwrap_err();
        refused(&e, "", "denied");
    }
    // A call id registered for another plugin, or none at all, reaches no workspace.
    let e = writer.run_as("c9", "other-plugin", "write", json!({"path": "a.txt", "data": "x"})).await.unwrap_err();
    assert!(e.message.contains("only while the tool call"), "{}", e.message);
    let e = writer.plugin.run_tool("write", json!({"path": "a.txt", "data": "x"}), ToolCtx { call_id: "unregistered".into(), ..Default::default() }).await.unwrap_err();
    assert!(e.message.contains("only while the tool call"), "{}", e.message);
    assert!(!writer.ws().join("a.txt").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn credentials_get_needs_the_provider_listed() {
    let l = load("media", perms(WorkspaceAccess::None));
    assert_eq!(l.run_as("c1", "media", "cred", json!({"provider": "openai"})).await.unwrap(), json!(r#"{"apiKey":"sk-test"}"#));
    let e = l.run_as("c2", "media", "cred", json!({"provider": "anthropic"})).await.unwrap_err();
    refused(&e, "credentials", "add it to permissions.credentials");
    // Listed, but nothing saved: the source's message reaches the plugin.
    let e = l.run_as("c3", "media", "cred", json!({"provider": "codex"})).await.unwrap_err();
    assert!(e.message.contains("no API key is saved for codex"), "{}", e.message);
}

/// Answers every request with its own body, and the request's content type in `x-ctype`.
fn echo_server() -> u16 {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for conn in listener.incoming() {
            let Ok(mut s) = conn else { continue };
            let mut buf = vec![];
            let mut chunk = [0u8; 4096];
            let (head_end, len, ctype) = loop {
                let n = s.read(&mut chunk).unwrap_or(0);
                if n == 0 {
                    break (buf.len(), 0, String::new());
                }
                buf.extend_from_slice(&chunk[..n]);
                if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&buf[..i]).to_ascii_lowercase();
                    let header = |k: &str| head.lines().find_map(|l| l.strip_prefix(k).map(|v| v.trim().to_string())).unwrap_or_default();
                    break (i + 4, header("content-length:").parse().unwrap_or(0), header("content-type:"));
                }
            };
            while buf.len() < head_end + len {
                let n = s.read(&mut chunk).unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
            }
            let body = &buf[head_end..];
            let _ = s.write_all(format!("HTTP/1.1 200 OK\r\nx-ctype: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).as_bytes());
            let _ = s.write_all(body);
        }
    });
    port
}

#[tokio::test(flavor = "multi_thread")]
async fn fetch_sends_and_returns_exact_bytes() {
    let port = echo_server();
    let l = load("media", perms(WorkspaceAccess::None));
    let url = format!("http://127.0.0.1:{port}/");
    // 0x00 0xff 0x80 would not survive a text body.
    let out = l.run_as("c1", "media", "echo_binary", json!({"url": url, "b64": "AP+A"})).await.unwrap();
    assert_eq!(out, json!("|AP+A"));

    let out = l.run_as("c2", "media", "echo_multipart", json!({"url": url})).await.unwrap();
    let (ctype, b64) = out.as_str().unwrap().split_once('|').unwrap();
    let boundary = ctype.strip_prefix("multipart/form-data; boundary=").expect(ctype);
    use base64::Engine;
    let body = base64::engine::general_purpose::STANDARD.decode(b64).unwrap();
    let mut want = format!("--{boundary}\r\nContent-Disposition: form-data; name=\"prompt\"\r\n\r\na cat\r\n").into_bytes();
    want.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"image[]\"; filename=\"in.png\"\r\nContent-Type: image/png\r\n\r\n").as_bytes());
    want.extend_from_slice(&[0, 255]);
    want.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    assert_eq!(body, want);
}
