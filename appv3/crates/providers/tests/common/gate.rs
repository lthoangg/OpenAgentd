//! An endpoint that keeps the start of request bodies and joins a continued
//! one, as the hosted model's does, and records every request. The agent
//! crate's `hosted_continue.rs` uses it too.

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
}

#[derive(Clone)]
pub struct Gate {
    pub url: String,
    pub state: Arc<Mutex<State>>,
}

fn sha(b: &[u8]) -> String {
    Sha256::digest(b).iter().map(|b| format!("{b:02x}")).collect()
}

impl Gate {
    pub async fn start(offers: bool) -> Self {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let gate = Gate { url: format!("http://{}/v1", l.local_addr().unwrap()), state: Arc::new(Mutex::new(State { offers, ..Default::default() })) };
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

    async fn serve(self, mut s: TcpStream) {
        let mut buf = vec![];
        let (head, body) = loop {
            if s.read_buf(&mut buf).await.unwrap_or(0) == 0 {
                return;
            }
            let Some(h) = buf.windows(4).position(|w| w == b"\r\n\r\n") else { continue };
            let head = String::from_utf8_lossy(&buf[..h]).to_string();
            let length = header(&head, "content-length").map_or(0, |v| v.parse().unwrap());
            if buf.len() >= h + 4 + length {
                break (head, buf[h + 4..h + 4 + length].to_vec());
            }
        };
        if head.starts_with("GET") {
            let features = if self.state.lock().unwrap().offers { json!(["continue_body"]) } else { json!([]) };
            let list = json!({"object": "list", "data": [{"id": "hosted-model", "max_model_len": 200_000, "features": features}]});
            return answer(&mut s, 200, &list.to_string()).await;
        }
        let (status, whole) = self.take(&head, body);
        match status {
            200 => reply(&mut s, &serde_json::from_slice(&whole.unwrap()).unwrap()).await,
            409 => answer(&mut s, 409, r#"{"error":{"code":"base_missing"}}"#).await,
            400 => answer(&mut s, 400, r#"{"error":{"code":"bad_json"}}"#).await,
            other => answer(&mut s, other, r#"{"error":{"code":"other"}}"#).await,
        }
    }

    fn take(&self, head: &str, body: Vec<u8>) -> (u16, Option<Vec<u8>>) {
        let mut st = self.state.lock().unwrap();
        let base = header(head, "x-openagentd-base");
        let keep: Option<usize> = header(head, "x-openagentd-keep").map(|v| v.parse().unwrap());
        let sent = body.len();
        let whole = match &base {
            None => Some(body),
            Some(b) => st.kept.get(b).map(|kept| [kept.clone(), body].concat()),
        };
        let scripted = st.script.pop_front();
        let status = match &whole {
            None => 409,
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
        (status, whole)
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
/// times first, `[hang]` says a word and then nothing more.
async fn reply(s: &mut TcpStream, request: &Value) {
    let messages = request["messages"].as_array().unwrap();
    let asked = messages.iter().rposition(|m| m["role"] == "user").unwrap_or(0);
    let prompt = messages[asked]["content"].to_string();
    let last = |mark: &str| prompt.rfind(mark).map(|at| prompt[at + mark.len()..].to_string());
    let steps: usize = last("[steps=").and_then(|t| t.split(']').next()?.parse().ok()).unwrap_or(0);
    let done = messages[asked..].iter().filter(|m| m["role"] == "tool").count();
    let n = messages.len();
    let delta = if done < steps {
        let arguments = json!({"command": format!("echo step {done}")}).to_string();
        json!({"reasoning_content": format!("thinking {n}"), "tool_calls": [{"index": 0, "id": format!("call_{n}"), "type": "function", "function": {"name": "shell", "arguments": arguments}}]})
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
    if prompt.contains("[hang]") {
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
