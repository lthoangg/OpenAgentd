//! An endpoint that keeps the start of request bodies and joins a continued
//! one, as the hosted model's does, takes uploaded clips through a storage
//! server of its own, and records every request. The agent crate's
//! `hosted_continue.rs` and `hosted_video.rs` use it too.

use appv3_providers::hosted_model::{ModelToken, ModelTokens, TokenRefusal};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

/// One model call.
#[derive(Clone)]
pub struct Call {
    pub base: Option<String>,
    pub keep: Option<usize>,
    pub request_id: String,
    /// The bytes that came.
    pub sent: usize,
    /// The body they stand for, joined when the call named a base; `None`
    /// when that base was not kept.
    pub whole: Option<Vec<u8>>,
    pub status: u16,
}

impl Call {
    pub fn json(&self) -> Value {
        serde_json::from_slice(self.whole.as_ref().expect("a known base")).expect("a JSON body")
    }
    /// The text of the messages the model would read.
    pub fn text(&self) -> String {
        self.json()["messages"].to_string()
    }
}

#[derive(Default)]
pub struct State {
    pub calls: Vec<Call>,
    pub kept: HashMap<String, Vec<u8>>,
    /// The model list names `continue_body`.
    pub offers: bool,
    /// Statuses to answer the next calls with, before the rules below.
    pub script: VecDeque<u16>,
    /// Refuse every continued call as `base_missing` after joining it, so
    /// the app also sends it whole and the two can be compared.
    pub compare: bool,
    /// The model list names `files`: clips may be uploaded and named.
    pub takes_files: bool,
    /// Every request for a clip's id (`POST /files`).
    pub asked: Vec<Value>,
    /// Refusals to answer the next `/files` requests with (0: no answer).
    pub file_script: VecDeque<(u16, &'static str)>,
    /// Refusals to answer the next chat calls that carry a clip with, before
    /// the rules below; `ID` in one stands for the newest clip's id.
    pub clip_script: VecDeque<(u16, &'static str)>,
    /// The ids of the clips the endpoint has, and what storage was sent.
    pub files: Vec<String>,
    pub storage: Vec<Put>,
    /// The status storage answers with (0: it takes the bytes and never answers).
    pub storage_status: u16,
}

/// One upload to storage.
#[derive(Clone)]
pub struct Put {
    pub head: String,
    pub body: Vec<u8>,
}

/// What stands for the credential in an upload link.
pub const LINK_SECRET: &str = "X-Signature=synthetic-link-secret";

/// The ids of the clips in a request's messages, in order.
pub fn clips(request: &Value) -> Vec<String> {
    let parts = request["messages"].as_array().unwrap().iter().filter_map(|m| m["content"].as_array()).flatten();
    parts.filter(|p| p["type"] == "file").map(|p| p["file"]["file_id"].as_str().unwrap().to_string()).collect()
}

/// The pictures in a request's messages, in order.
pub fn pictures(request: &Value) -> Vec<String> {
    let parts = request["messages"].as_array().unwrap().iter().filter_map(|m| m["content"].as_array()).flatten();
    parts.filter(|p| p["type"] == "image_url").map(|p| p["image_url"]["url"].as_str().unwrap().to_string()).collect()
}

#[derive(Clone)]
pub struct Gate {
    pub url: String,
    storage_url: String,
    pub state: Arc<Mutex<State>>,
}

fn sha(b: &[u8]) -> String {
    Sha256::digest(b).iter().map(|b| format!("{b:02x}")).collect()
}

impl Gate {
    pub async fn start(offers: bool) -> Self {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let storage = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let gate = Gate {
            url: format!("http://{}/v1", l.local_addr().unwrap()),
            storage_url: format!("http://{}", storage.local_addr().unwrap()),
            state: Arc::new(Mutex::new(State { offers, storage_status: 200, ..Default::default() })),
        };
        let store = gate.clone();
        tokio::spawn(async move {
            loop {
                let (s, _) = storage.accept().await.unwrap();
                let gate = store.clone();
                tokio::spawn(async move { gate.store(s).await });
            }
        });
        let serve = gate.clone();
        tokio::spawn(async move {
            loop {
                let (s, _) = l.accept().await.unwrap();
                let gate = serve.clone();
                tokio::spawn(async move { gate.serve(s).await });
            }
        });
        gate
    }

    pub fn calls(&self) -> Vec<Call> {
        self.state.lock().unwrap().calls.clone()
    }

    pub fn last(&self) -> Call {
        self.calls().pop().expect("a call")
    }

    /// Storage: takes a clip's bytes at the link the gate gave.
    async fn store(self, mut s: TcpStream) {
        let Some((head, body)) = read(&mut s).await else { return };
        let status = {
            let mut st = self.state.lock().unwrap();
            if st.storage_status == 200 {
                st.files.push(format!("file-{}", sha(&body)));
            }
            st.storage.push(Put { head, body });
            st.storage_status
        };
        if status == 0 {
            // Until the app gives up.
            let _ = s.read(&mut [0u8; 1]).await;
            return;
        }
        if status == 307 {
            let _ = s.write_all(format!("HTTP/1.1 307 X\r\nlocation: {}/elsewhere\r\ncontent-length: 0\r\nconnection: close\r\n\r\n", self.storage_url).as_bytes()).await;
            return;
        }
        answer(&mut s, status, "<Error>the link is quoted here: X-Signature=synthetic-link-secret</Error>").await;
    }

    /// `POST /files` and `GET /files/ID`.
    fn file(&self, head: &str, body: &[u8]) -> (u16, String) {
        assert!(header(head, "authorization").is_some_and(|a| a.starts_with("Bearer synthetic.")), "{head}");
        let mut st = self.state.lock().unwrap();
        if head.starts_with("POST") {
            st.asked.push(serde_json::from_slice(body).unwrap());
        }
        if let Some((status, error)) = st.file_script.pop_front() {
            return (status, error.into());
        }
        let id = match head.starts_with("POST") {
            true => format!("file-{}", st.asked.last().unwrap()["sha256"].as_str().unwrap()),
            false => head.split_whitespace().nth(1).unwrap().rsplit('/').next().unwrap().to_string(),
        };
        if st.files.contains(&id) {
            return (200, json!({"id": id, "status": "ready", "seconds": 12, "width": 1280, "height": 720, "bytes": 1}).to_string());
        }
        if head.starts_with("GET") {
            return (404, json!({"error": {"code": "file_missing", "file_id": id}}).to_string());
        }
        let link = format!("{}/{id}?{LINK_SECRET}", self.storage_url);
        (
            200,
            json!({"id": id, "status": "pending", "upload": {"method": "PUT", "url": link, "headers": {"Content-Type": "video/mp4", "x-checksum": "abc"}, "expires_in": 900}})
                .to_string(),
        )
    }

    /// Why the endpoint refuses a chat call over its pictures or clips.
    fn clip_refusal(st: &mut State, request: &Value) -> Option<(u16, String)> {
        if pictures(request).len() > 64 {
            return Some((400, json!({"error": {"code": "too_many_images"}}).to_string()));
        }
        let named = clips(request);
        let newest = named.last()?;
        if let Some((status, error)) = st.clip_script.pop_front() {
            return Some((status, error.replace("ID", newest)));
        }
        let error = |code: &str, id: Option<&String>| json!({"error": {"code": code, "file_id": id}}).to_string();
        if !st.takes_files {
            return Some((400, error("unsupported_content", None)));
        }
        if named.len() > 2 {
            return Some((400, error("too_many_clips", None)));
        }
        named.iter().find(|id| !st.files.contains(id)).map(|id| (404, error("file_missing", Some(id))))
    }

    async fn serve(self, mut s: TcpStream) {
        let Some((head, body)) = read(&mut s).await else { return };
        if head.split_whitespace().nth(1).is_some_and(|p| p.starts_with("/v1/files")) {
            let (status, body) = self.file(&head, &body);
            if status == 0 {
                let _ = s.read(&mut [0u8; 1]).await;
                return;
            }
            return answer(&mut s, status, &body).await;
        }
        if head.starts_with("GET") {
            let (offers, takes_files) = {
                let st = self.state.lock().unwrap();
                (st.offers, st.takes_files)
            };
            let features: Vec<&str> = [(offers, "continue_body"), (takes_files, "files")].into_iter().filter(|f| f.0).map(|f| f.1).collect();
            let mut model = json!({"id": "hosted-model", "max_model_len": 200_000, "features": features});
            if takes_files {
                model["files"] = json!({"max_bytes": 52_428_800, "max_seconds": 600, "max_per_request": 2});
            }
            return answer(&mut s, 200, &json!({"object": "list", "data": [model]}).to_string()).await;
        }
        let (status, whole, clip) = self.take(&head, body);
        if let Some(error) = clip {
            return answer(&mut s, status, &error).await;
        }
        match status {
            200 => reply(&mut s, &serde_json::from_slice(&whole.unwrap()).unwrap()).await,
            409 => answer(&mut s, 409, r#"{"error":{"code":"base_missing"}}"#).await,
            400 => answer(&mut s, 400, r#"{"error":{"code":"bad_json"}}"#).await,
            other => answer(&mut s, other, r#"{"error":{"code":"other"}}"#).await,
        }
    }

    fn take(&self, head: &str, body: Vec<u8>) -> (u16, Option<Vec<u8>>, Option<String>) {
        let mut st = self.state.lock().unwrap();
        let base = header(head, "x-openagentd-base");
        let keep: Option<usize> = header(head, "x-openagentd-keep").map(|v| v.parse().unwrap());
        let sent = body.len();
        let whole = match &base {
            None => Some(body),
            Some(b) => st.kept.get(b).map(|kept| [kept.clone(), body].concat()),
        };
        let scripted = st.script.pop_front();
        let clip = whole.as_ref().and_then(|w| Self::clip_refusal(&mut st, &serde_json::from_slice(w).unwrap()));
        let status = match &whole {
            None => 409,
            Some(_) if clip.is_some() => clip.as_ref().unwrap().0,
            Some(_) if scripted.is_some() => scripted.unwrap(),
            Some(_) if st.compare && base.is_some() => 409,
            Some(w) => {
                serde_json::from_slice::<Value>(w).expect("the joined body is JSON");
                if let Some(n) = keep {
                    // A whole answer replaces the base the call went on from.
                    if let Some(b) = &base {
                        st.kept.remove(b);
                    }
                    st.kept.insert(sha(&w[..n]), w[..n].to_vec());
                }
                200
            }
        };
        let request_id = header(head, "x-openagentd-request").expect("a request id");
        st.calls.push(Call { base, keep, request_id, sent, whole: whole.clone(), status });
        (status, whole, clip.map(|c| c.1))
    }
}

/// One request: its head and its body.
async fn read(s: &mut TcpStream) -> Option<(String, Vec<u8>)> {
    let mut buf = vec![];
    loop {
        if s.read_buf(&mut buf).await.unwrap_or(0) == 0 {
            return None;
        }
        let Some(h) = buf.windows(4).position(|w| w == b"\r\n\r\n") else { continue };
        let head = String::from_utf8_lossy(&buf[..h]).to_string();
        let length = header(&head, "content-length").map_or(0, |v| v.parse().unwrap());
        if buf.len() >= h + 4 + length {
            return Some((head, buf[h + 4..h + 4 + length].to_vec()));
        }
    }
}

fn header(head: &str, name: &str) -> Option<String> {
    head.lines().find_map(|l| l.split_once(": ").filter(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.trim().to_string()))
}

async fn answer(s: &mut TcpStream, status: u16, body: &str) {
    let _ = s.write_all(format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()).as_bytes()).await;
    let _ = s.shutdown().await;
}

/// Answers as the last user message asks: `[steps=N]` runs a shell command N
/// times first, `[read=FILE]` reads a file before that, and a final `[hang]`
/// says a word and then nothing more.
async fn reply(s: &mut TcpStream, request: &Value) {
    let messages = request["messages"].as_array().unwrap();
    let asked = messages.iter().rposition(|m| m["role"] == "user").unwrap_or(0);
    let prompt = messages[asked]["content"].to_string();
    let last = |mark: &str| prompt.rfind(mark).map(|at| prompt[at + mark.len()..].to_string());
    let mark = |mark: &str| last(mark).and_then(|t| Some(t.split(']').next()?.to_string()));
    let file = mark("[read=");
    let steps = mark("[steps=").and_then(|t| t.parse::<usize>().ok()).unwrap_or(0) + usize::from(file.is_some());
    let done = messages[asked..].iter().filter(|m| m["role"] == "tool").count();
    let n = messages.len();
    let delta = if done < steps {
        let (tool, arguments) = match file.filter(|_| done == 0) {
            Some(file) => ("read", json!({"path": file}).to_string()),
            None => ("shell", json!({"command": format!("echo step {done}")}).to_string()),
        };
        json!({"reasoning_content": format!("thinking {n}"), "tool_calls": [{"index": 0, "id": format!("call_{n}"), "type": "function", "function": {"name": tool, "arguments": arguments}}]})
    } else {
        json!({"content": format!("Answer {n} – xong.")})
    };
    if request["stream"] != true {
        let message = json!({"role": "assistant", "content": format!("Answer {n}.")});
        return answer(s, 200, &json!({"choices": [{"index": 0, "message": message, "finish_reason": "stop"}]}).to_string()).await;
    }
    let finish = if done < steps { "tool_calls" } else { "stop" };
    let chunk =
        |delta: &Value, finish: Value| format!("data: {}\n\n", json!({"id": "c", "created": 1, "model": "m", "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}));
    let _ = s.write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n").await;
    let _ = s.write_all(chunk(&delta, Value::Null).as_bytes()).await;
    // At the end only: a message stopped before its reply began goes out joined
    // with the next one, which is to be answered.
    if prompt.trim_end_matches('"').ends_with("[hang]") {
        let mut rest = [0u8; 1];
        let _ = s.read(&mut rest).await;
        return;
    }
    let _ = s.write_all(format!("{}data: [DONE]\n\n", chunk(&json!({}), json!(finish))).as_bytes()).await;
    let _ = s.shutdown().await;
}

/// Synthetic tokens for one account.
#[derive(Default)]
pub struct Tokens(AtomicU32);

#[async_trait::async_trait]
impl ModelTokens for Tokens {
    async fn token(&self) -> Result<ModelToken, TokenRefusal> {
        Ok(ModelToken::new(format!("synthetic.{}", self.0.fetch_add(1, Ordering::SeqCst))))
    }
    fn forget(&self, _: &ModelToken) {}
    fn account(&self) -> Option<String> {
        Some("synthetic-account".into())
    }
}
