//! A stand-in model provider and this install's background server, for the
//! tests that run the agent. Nothing here touches real user data.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};

pub fn http(status: &str, headers: &str, body: &str) -> String {
    format!("HTTP/1.1 {status}\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
}

/// One reply as a stream. The chunk with a finish reason reports 10 prompt
/// and 5 completion tokens, as a provider does for each call.
pub fn stream(deltas: &[(Value, Value)]) -> String {
    let mut sse = String::new();
    for (delta, finish) in deltas {
        let mut chunk = json!({"id": "c", "object": "chat.completion.chunk", "created": 0, "model": "mock-1", "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]});
        if !finish.is_null() {
            chunk["usage"] = json!({"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15});
        }
        sse += &format!("data: {chunk}\n\n");
    }
    http("200 OK", "Content-Type: text/event-stream\r\n", &(sse + "data: [DONE]\n\n"))
}

/// The model answers with `text`.
pub fn says(text: &str) -> String {
    stream(&[(json!({"role": "assistant", "content": text}), Value::Null), (json!({}), json!("stop"))])
}

/// The model calls one tool.
pub fn calls(tool: &str, arguments: Value) -> String {
    let call = json!({"role": "assistant", "tool_calls": [{"index": 0, "id": "call_1", "type": "function", "function": {"name": tool, "arguments": arguments.to_string()}}]});
    stream(&[(call, Value::Null), (json!({}), json!("tool_calls"))])
}

/// One HTTP request read from `stream`: its request line and its body.
pub fn read_request(stream: &TcpStream) -> (String, Vec<u8>) {
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let (mut request_line, mut line, mut len) = (String::new(), String::new(), 0usize);
    let _ = reader.read_line(&mut request_line);
    while reader.read_line(&mut line).unwrap_or(0) > 0 && line != "\r\n" {
        if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
            len = v.trim().parse().unwrap_or(0);
        }
        line.clear();
    }
    let mut body = vec![0; len];
    let _ = reader.read_exact(&mut body);
    (request_line, body)
}

/// An OpenAI-compatible endpoint. `chat(n)` is the whole HTTP response to
/// chat request `n` (from 0), and `GET /models` lists `mock-1`. Returns its
/// base URL and the body of every chat request.
pub fn provider(chat: impl Fn(usize) -> String + Send + 'static) -> (String, Arc<Mutex<Vec<String>>>) {
    provider_reading(move |n, _| chat(n))
}

/// [`provider`] whose answer also reads the request's body: for runs where
/// more than one session asks the model, in no fixed order.
pub fn provider_reading(chat: impl Fn(usize, &str) -> String + Send + 'static) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://127.0.0.1:{}/v1", listener.local_addr().unwrap().port());
    let bodies = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = bodies.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let (request_line, body) = read_request(&stream);
            let response = if request_line.contains("/chat/completions") {
                let body = String::from_utf8_lossy(&body).into_owned();
                let n = {
                    let mut all = seen.lock().unwrap();
                    all.push(body.clone());
                    all.len() - 1
                };
                chat(n, &body)
            } else if request_line.contains("/models") {
                http("200 OK", "Content-Type: application/json\r\n", r#"{"object":"list","data":[{"id":"mock-1","object":"model"}]}"#)
            } else {
                http("404 Not Found", "", "")
            };
            let _ = stream.write_all(response.as_bytes());
        }
    });
    (base, bodies)
}

/// Writes the install's settings (`mock-1` listed when `listed`).
pub fn settings(root: &Path, listed: bool) {
    let models = if listed { "providers:\n  local:\n    cached_models:\n    - mock-1\n" } else { "" };
    std::fs::create_dir_all(root.join("config")).unwrap();
    std::fs::write(root.join("config/settings.yaml"), format!("title_generation:\n  enabled: false\n{models}")).unwrap();
}

/// A base URL nothing listens on.
pub fn nobody_home() -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    format!("http://127.0.0.1:{}/v1", listener.local_addr().unwrap().port())
}

/// This install's background server, stopped when dropped.
pub struct Server {
    pub root: std::path::PathBuf,
}

impl Server {
    pub fn start(root: &Path, base: &str) -> Server {
        settings(root, true);
        let port = super::free_port();
        std::fs::write(root.join("config/server.yaml"), format!("host: 127.0.0.1\nport: {port}\n")).unwrap();
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_agentd"));
        cmd.args(["server", "start"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        super::sandbox(&mut cmd, root);
        cmd.env("LOCALAI_BASE_URL", base);
        assert!(cmd.status().unwrap().success(), "the server started");
        Server { root: root.to_path_buf() }
    }

    pub fn log(&self) -> String {
        std::fs::read_to_string(self.root.join("state/logs/app/app.log")).unwrap_or_default()
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_agentd"));
        cmd.args(["server", "stop"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        super::sandbox(&mut cmd, &self.root);
        let _ = cmd.status();
    }
}

/// `agentd <args>` in the install under `root`, from `root/proj`, with the
/// `local` provider at `base`; stdin is empty.
pub fn agentd(root: &Path, base: &str, args: &[&str]) -> std::process::Output {
    let workspace = root.join("proj");
    std::fs::create_dir_all(&workspace).unwrap();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_agentd"));
    cmd.args(args).current_dir(&workspace).stdin(Stdio::null());
    super::sandbox(&mut cmd, root);
    cmd.env("LOCALAI_BASE_URL", base);
    cmd.output().expect("run agentd")
}
