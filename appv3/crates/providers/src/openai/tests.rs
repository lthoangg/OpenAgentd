use super::*;

fn h(d: CompletionsDialect) -> CompletionsHandler {
    CompletionsHandler::new("m", "https://api.openai.com/v1", vec![], d)
}

fn content_types(req: &reqwest::Request) -> Vec<String> {
    req.headers().get_all(reqwest::header::CONTENT_TYPE).iter().map(|v| v.to_str().unwrap().to_string()).collect()
}

/// ChatGPT's Codex backend rejects a doubled header with HTTP 400
/// "Unsupported content type"; `.json()` must not add a second one.
#[test]
fn codex_request_sends_one_content_type() {
    let headers = vec![("Content-Type".into(), "application/json".into()), ("Authorization".into(), "Bearer t".into())];
    let mut h = ResponsesHandler::new("m", "http://127.0.0.1:1", headers, false);
    h.flavor = Flavor::Codex(Arc::new(CodexTurn { turn_state: Default::default(), supports_reasoning_summary: true }));
    let req = h.request(&shared_client(), &json!({"model": "m"}), &Kwargs::new()).build().unwrap();
    assert_eq!(content_types(&req), vec!["application/json"]);
}

#[test]
fn completions_request_sends_one_content_type() {
    let headers = vec![("Content-Type".into(), "application/json".into())];
    let h = CompletionsHandler::new("m", "http://127.0.0.1:1", headers, CompletionsDialect::OpenAi);
    let req = h.request(&shared_client(), &json!({"model": "m"}), &Kwargs::new()).build().unwrap();
    assert_eq!(content_types(&req), vec!["application/json"]);
}

#[test]
fn grok_flavor_adds_request_headers_on_both_apis() {
    let mut kw = Kwargs::new();
    kw.insert("session_id".into(), json!("s1"));
    let has_conv = |req: &reqwest::Request| req.headers().get("x-grok-conv-id").and_then(|v| v.to_str().ok()) == Some("s1");
    let mut c = CompletionsHandler::new("m", "http://127.0.0.1:1", vec![], CompletionsDialect::OpenAi);
    c.flavor = Flavor::Grok;
    assert!(has_conv(&c.request(&shared_client(), &json!({"model": "m"}), &kw).build().unwrap()));
    let mut r = ResponsesHandler::new("m", "http://127.0.0.1:1", vec![], true);
    r.flavor = Flavor::Grok;
    assert!(has_conv(&r.request(&shared_client(), &json!({"model": "m"}), &kw).build().unwrap()));
}

#[test]
fn assistant_content_rules_match_v2() {
    let tc = ToolCall::new("c1", "read", "{}");
    let msgs = vec![
        ChatMessage::user("hi"),
        ChatMessage::Assistant(AssistantMessage { tool_calls: Some(vec![tc]), ..Default::default() }),
        ChatMessage::tool("c1", Some("read".into()), "ok"),
        ChatMessage::Assistant(AssistantMessage { reasoning_content: Some("thinking".into()), ..Default::default() }),
        ChatMessage::Assistant(AssistantMessage::default()),
    ];
    let out = convert_messages(&msgs, CompletionsDialect::OpenAi);
    assert_eq!(out[1]["content"], "");
    assert_eq!(out[1]["tool_calls"][0]["function"]["name"], "read");
    assert_eq!(out[2], json!({"role": "tool", "content": "ok", "tool_call_id": "c1", "name": "read"}));
    assert_eq!(out[3]["content"], "thinking");
    assert_eq!(out[4]["content"], "...");
}

/// Only the self-hosted dialect sends earlier reasoning back, next to the
/// content or tool calls; a reasoning-only turn keeps it as content.
#[test]
fn self_hosted_sends_earlier_reasoning() {
    let tc = ToolCall::new("c1", "read", "{}");
    let msgs = vec![
        ChatMessage::user("hi"),
        ChatMessage::Assistant(AssistantMessage { reasoning_content: Some("plan".into()), tool_calls: Some(vec![tc]), ..Default::default() }),
        ChatMessage::tool("c1", Some("read".into()), "ok"),
        ChatMessage::Assistant(AssistantMessage { reasoning_content: Some("check".into()), content: Some("done".into()), ..Default::default() }),
        ChatMessage::Assistant(AssistantMessage { reasoning_content: Some("only".into()), ..Default::default() }),
    ];
    let out = convert_messages(&msgs, CompletionsDialect::Legacy);
    assert_eq!(out[1]["reasoning_content"], "plan");
    assert_eq!(out[3]["reasoning_content"], "check");
    assert_eq!((&out[4]["content"], out[4].get("reasoning_content")), (&json!("only"), None));
    let out = convert_messages(&msgs, CompletionsDialect::OpenAi);
    assert!(out.iter().all(|m| m.get("reasoning_content").is_none()));
}

#[test]
fn request_fields_per_dialect() {
    let mut kw = Kwargs::new();
    kw.insert("max_tokens".into(), json!(100));
    kw.insert("thinking_level".into(), json!("high"));
    let b = h(CompletionsDialect::OpenAi).build_request(&[ChatMessage::user("x")], None, true, &kw);
    assert_eq!(b["max_completion_tokens"], 100);
    assert_eq!(b["reasoning_effort"], "high");
    assert_eq!(b["stream_options"], json!({"include_usage": true}));
    let b = h(CompletionsDialect::DeepSeek).build_request(&[ChatMessage::user("x")], None, true, &kw);
    assert_eq!(b["max_tokens"], 100);
    assert_eq!(b["thinking"], json!({"type": "enabled"}));
    let mut kw2 = Kwargs::new();
    kw2.insert("thinking_level".into(), json!("none"));
    let b = h(CompletionsDialect::Zai).build_request(&[ChatMessage::user("x")], None, false, &kw2);
    assert_eq!(b["thinking"], json!({"type": "disabled"}));
    assert!(b.get("reasoning_effort").is_none());
}

/// Qwen-style templates on self-hosted servers switch thinking only through
/// `chat_template_kwargs`; other dialects never send it.
#[test]
fn self_hosted_thinking_level_sets_the_template_switch() {
    let body = |d: CompletionsDialect, level: Option<&str>| {
        let mut kw = Kwargs::new();
        if let Some(l) = level {
            kw.insert("thinking_level".into(), json!(l));
        }
        h(d).build_request(&[ChatMessage::user("x")], None, false, &kw)
    };
    let off = body(CompletionsDialect::Legacy, Some("none"));
    assert_eq!((&off["reasoning_effort"], &off["chat_template_kwargs"]), (&json!("none"), &json!({"enable_thinking": false})));
    assert_eq!(body(CompletionsDialect::Legacy, Some("off"))["chat_template_kwargs"], json!({"enable_thinking": false}));
    let on = body(CompletionsDialect::Legacy, Some("high"));
    assert_eq!((&on["reasoning_effort"], &on["chat_template_kwargs"]), (&json!("high"), &json!({"enable_thinking": true, "reasoning_effort": "high"})));
    assert_eq!(body(CompletionsDialect::Legacy, Some("xhigh"))["chat_template_kwargs"], json!({"enable_thinking": true, "reasoning_effort": "xhigh"}));
    let unset = body(CompletionsDialect::Legacy, None);
    assert!(unset.get("chat_template_kwargs").is_none() && unset.get("reasoning_effort").is_none());
    assert!(body(CompletionsDialect::OpenAi, Some("none")).get("chat_template_kwargs").is_none());
}

/// vLLM sends reasoning only as `reasoning`; other servers use
/// `reasoning_content` or `reasoning_text`, and some send `reasoning` as an object.
#[test]
fn reads_reasoning_under_each_field_name() {
    let reply = |m: Value| h(CompletionsDialect::Legacy).parse_response(&json!({"choices": [{"message": m}]}), None).reasoning_content;
    assert_eq!(reply(json!({"content": "a", "reasoning": "r"})).as_deref(), Some("r"));
    assert_eq!(reply(json!({"reasoning_content": "c", "reasoning": "r"})).as_deref(), Some("c"));
    assert_eq!(reply(json!({"reasoning_content": "", "reasoning": "r", "reasoning_text": "t"})).as_deref(), Some("r"));
    assert_eq!(reply(json!({"reasoning": {"effort": "high"}, "reasoning_text": "t"})).as_deref(), Some("t"));
    assert_eq!(reply(json!({"reasoning": ""})), None);
    let delta = |d: Value| parse_stream_chunk_ext(&json!({"choices": [{"index": 0, "delta": d}]}), false).unwrap().choices[0].delta.reasoning_content.clone();
    assert_eq!(delta(json!({"reasoning": "step"})).as_deref(), Some("step"));
    assert_eq!(delta(json!({"reasoning_content": "", "reasoning": "step"})).as_deref(), Some("step"));
    assert_eq!(delta(json!({"reasoning": {"summary": "x"}})), None);
    assert_eq!(delta(json!({"content": "hi"})), None);
}

#[test]
fn sanitize_drops_orphans() {
    let msgs = vec![
        ChatMessage::Assistant(AssistantMessage { tool_calls: Some(vec![ToolCall::new("a", "x", "{}")]), ..Default::default() }),
        ChatMessage::user("interrupt"),
        ChatMessage::tool("a", None, "late"),
    ];
    let out = sanitize_tool_pairs(&msgs);
    assert_eq!(out.len(), 2);
    assert!(out[0].as_assistant().unwrap().tool_calls.is_none());
}

#[test]
fn sanitize_borrows_a_well_paired_transcript() {
    let msgs = vec![
        ChatMessage::user("go"),
        ChatMessage::Assistant(AssistantMessage { tool_calls: Some(vec![ToolCall::new("a", "x", "{}"), ToolCall::new("b", "y", "{}")]), ..Default::default() }),
        ChatMessage::tool("b", None, "rb"),
        ChatMessage::tool("a", None, "ra"),
        ChatMessage::Assistant(AssistantMessage { content: Some("done".into()), ..Default::default() }),
    ];
    assert!(matches!(sanitize_tool_pairs(&msgs), std::borrow::Cow::Borrowed(_)));
}

#[test]
fn sanitize_keeps_good_pairs_while_fixing_bad_ones() {
    let msgs = vec![
        ChatMessage::Assistant(AssistantMessage { tool_calls: Some(vec![ToolCall::new("a", "x", "{}")]), ..Default::default() }),
        ChatMessage::tool("a", None, "ra"),
        ChatMessage::tool("a", None, "duplicate"),
        ChatMessage::Assistant(AssistantMessage {
            content: Some("half".into()),
            tool_calls: Some(vec![ToolCall::new("b", "x", "{}"), ToolCall::new("c", "x", "{}")]),
            ..Default::default()
        }),
        ChatMessage::tool("b", None, "rb"),
        ChatMessage::user("next"),
    ];
    let out = sanitize_tool_pairs(&msgs);
    let shape: Vec<(String, Option<String>, bool)> =
        out.iter().map(|m| (m.role().to_string(), m.content().map(String::from), m.as_assistant().map(|a| a.tool_calls.is_some()).unwrap_or(false))).collect();
    assert_eq!(
        shape,
        vec![
            ("assistant".into(), None, true),
            ("tool".into(), Some("ra".into()), false),
            ("assistant".into(), Some("half".into()), false),
            ("user".into(), Some("next".into()), false),
        ]
    );
}

#[test]
fn responses_stream_tool_call() {
    let mut p = ResponsesStreamParser::new("m".into());
    p.feed(&json!({"type": "response.created", "response": {"id": "r1"}}), "").unwrap();
    p.feed(&json!({"type": "response.output_item.added", "output_index": 0, "item": {"type": "function_call", "id": "fc_1", "call_id": "call_1", "name": "read"}}), "").unwrap();
    let c = p.feed(&json!({"type": "response.function_call_arguments.delta", "item_id": "fc_1", "output_index": 0, "delta": "{\"a\""}), "").unwrap();
    let d = &c[0].choices[0].delta.tool_calls.as_ref().unwrap()[0];
    assert_eq!(d.id.as_deref(), Some("call_1"));
    assert_eq!(d.function.as_ref().unwrap().name.as_deref(), Some("read"));
    let c = p.feed(&json!({"type": "response.function_call_arguments.done", "item_id": "fc_1", "arguments": "{\"a\":1}"}), "").unwrap();
    assert_eq!(c[0].choices[0].delta.tool_calls.as_ref().unwrap()[0].function.as_ref().unwrap().arguments, None);
}

fn streamed_text(chunks: &[ChatCompletionChunk]) -> String {
    chunks.iter().filter_map(|c| c.choices.first()).filter_map(|ch| ch.delta.content.clone()).collect()
}

/// A message delivered only as a finished item (no `output_text.delta`)
/// used to read as an empty response and trigger retries.
#[test]
fn responses_stream_keeps_text_sent_only_in_the_finished_item() {
    let mut p = ResponsesStreamParser::new("m".into());
    p.feed(&json!({"type": "response.created", "response": {"id": "r1"}}), "").unwrap();
    let item = json!({"type": "message", "id": "msg_1", "role": "assistant", "content": [{"type": "output_text", "text": "CI is still running."}]});
    let c = p.feed(&json!({"type": "response.output_item.done", "output_index": 1, "item": item}), "").unwrap();
    assert_eq!(streamed_text(&c), "CI is still running.");
}

#[test]
fn responses_stream_does_not_repeat_streamed_text_from_the_finished_item() {
    let mut p = ResponsesStreamParser::new("m".into());
    let mut all = vec![];
    all.extend(p.feed(&json!({"type": "response.output_text.delta", "item_id": "msg_1", "delta": "Hello"}), "").unwrap());
    all.extend(p.feed(&json!({"type": "response.output_text.done", "item_id": "msg_1", "text": "Hello"}), "").unwrap());
    let item = json!({"type": "message", "id": "msg_1", "content": [{"type": "output_text", "text": "Hello"}]});
    all.extend(p.feed(&json!({"type": "response.output_item.done", "item": item}), "").unwrap());
    assert_eq!(streamed_text(&all), "Hello");
}

#[test]
fn responses_stream_keeps_text_sent_only_in_output_text_done() {
    let mut p = ResponsesStreamParser::new("m".into());
    let c = p.feed(&json!({"type": "response.output_text.done", "item_id": "msg_1", "text": "Done."}), "").unwrap();
    assert_eq!(streamed_text(&c), "Done.");
}

#[test]
fn responses_stream_reads_usage_from_an_incomplete_response() {
    let mut p = ResponsesStreamParser::new("m".into());
    let ev = json!({"type": "response.incomplete", "response": {"status": "incomplete", "incomplete_details": {"reason": "max_output_tokens"}, "usage": {"input_tokens": 10, "output_tokens": 4, "total_tokens": 14}}});
    let c = p.feed(&ev, "").unwrap();
    assert!(c.iter().any(|c| c.usage.is_some()), "usage chunk missing");
}

/// A reply cut at the output limit must end the stream as `length`, winning
/// over the `stop` an earlier `response.output_text.done` already sent: the
/// agent continues a cut-off reply only when the last finish reason says so.
#[test]
fn output_limit_responses_incomplete_ends_as_length() {
    let mut p = ResponsesStreamParser::new("m".into());
    p.feed(&json!({"type": "response.created", "response": {"id": "r1"}}), "").unwrap();
    p.feed(&json!({"type": "response.output_text.done", "item_id": "msg_1", "text": "Hello"}), "").unwrap();
    let c = p.feed(&json!({"type": "response.incomplete", "response": {"status": "incomplete", "incomplete_details": {"reason": "max_output_tokens"}}}), "").unwrap();
    let finish: Vec<_> = c.iter().filter_map(|c| c.choices.first()).filter_map(|ch| ch.finish_reason.as_deref()).collect();
    assert_eq!(finish.last(), Some(&"length"), "incomplete ended as {finish:?}");
}

/// Another `incomplete_details.reason` (a content filter, say) is not an
/// output limit: it keeps the finish reason the stream already ended with.
#[test]
fn output_limit_other_incomplete_reasons_stay_as_they_are() {
    let mut p = ResponsesStreamParser::new("m".into());
    let c = p.feed(&json!({"type": "response.incomplete", "response": {"status": "incomplete", "incomplete_details": {"reason": "content_filter"}}}), "").unwrap();
    assert!(!c.iter().any(|c| c.choices.iter().any(|ch| ch.finish_reason.is_some())), "content_filter set a finish reason");
}

/// An `error` event sent mid-stream is the provider's error: it reaches the
/// retry logic with the provider's status and message, instead of being
/// dropped and letting a partial reply end as complete.
#[test]
fn error_mid_stream_responses_error_event() {
    let mut p = ResponsesStreamParser::new("m".into());
    p.feed(&json!({"type": "response.created", "response": {"id": "r1"}}), "").unwrap();
    let r = p.feed(&json!({"type": "error", "error": {"message": "rate limited", "code": "rate_limit_exceeded"}}), "");
    let e = r.expect_err("the error event was dropped");
    assert_eq!(e.status(), Some(429));
    assert!(e.to_string().contains("rate limited"), "{e}");
}

/// Local SSE server: a content chunk, then a Chat Completions error chunk.
async fn completions_error_server() -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut s, _) = l.accept().await.unwrap();
        let mut buf = vec![0u8; 65536];
        let _ = s.read(&mut buf).await;
        let body = concat!(
            "data: {\"id\":\"c\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"hi\"},\"finish_reason\":null}]}\n\n",
            "data: {\"error\":{\"message\":\"slow down\",\"code\":\"slow_down\"}}\n\n",
        );
        let head = format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
        let _ = s.write_all(head.as_bytes()).await;
        let _ = s.write_all(body.as_bytes()).await;
        let _ = s.shutdown().await;
    });
    format!("http://{addr}")
}

/// A Chat Completions stream that sends `{"error": …}` mid-reply: the error
/// reaches the retry logic with the provider's status and message, instead
/// of the chunk being dropped and the partial reply ending as complete.
#[tokio::test]
async fn error_mid_stream_completions_error_chunk() {
    let base = completions_error_server().await;
    let h = CompletionsHandler::new("m", &base, vec![], CompletionsDialect::OpenAi);
    let client = shared_client();
    let mut s = h.stream(&client, &[ChatMessage::user("hi")], None, &Kwargs::new()).await.unwrap();
    let mut err = None;
    while let Some(c) = s.next().await {
        if let Err(e) = c {
            err = Some(e);
            break;
        }
    }
    let e = err.expect("the error chunk was dropped");
    assert_eq!(e.status(), Some(503));
    assert!(e.to_string().contains("slow down"), "{e}");
}

/// Local SSE server: a Responses stream that never sends its terminal event.
async fn responses_cut_server() -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut s, _) = l.accept().await.unwrap();
        let mut buf = vec![0u8; 65536];
        let _ = s.read(&mut buf).await;
        let body = concat!(
            "data: {\"type\":\"response.created\",\"response\":{\"id\":\"r1\"}}\n\n",
            "data: {\"type\":\"response.output_text.delta\",\"item_id\":\"m1\",\"delta\":\"hi\"}\n\n",
            // no response.completed / response.incomplete: the connection cut
        );
        let head = format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
        let _ = s.write_all(head.as_bytes()).await;
        let _ = s.write_all(body.as_bytes()).await;
        let _ = s.shutdown().await;
    });
    format!("http://{addr}")
}

/// A Responses stream that ends before `response.completed` /
/// `response.incomplete` is a cut connection, not a finished reply: it ends
/// as a cut stream of its own kind (D5), so the partial reply is not kept
/// and the retry treats it as the stream's own failure, not a transport one.
#[tokio::test]
async fn no_terminal_event_responses_cut_stream() {
    let base = responses_cut_server().await;
    let h = ResponsesHandler::new("m", &base, vec![], false);
    let client = shared_client();
    let mut s = h.stream(&client, &[ChatMessage::user("hi")], None, &Kwargs::new()).await.unwrap();
    let mut err = None;
    while let Some(c) = s.next().await {
        if let Err(e) = c {
            err = Some(e);
            break;
        }
    }
    let e = err.expect("a cut Responses stream ended without an error");
    assert!(matches!(e, ProviderError::StreamCut(_)), "{e:?}");
}

/// Local SSE server: a Responses stream whose `response.completed` arrives,
/// then the connection breaks with more promised than sent, so the client's
/// next read errors after the ending.
async fn responses_completed_then_broken_read_server() -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut s, _) = l.accept().await.unwrap();
        let mut buf = vec![0u8; 65536];
        let _ = s.read(&mut buf).await;
        let body = concat!(
            "data: {\"type\":\"response.created\",\"response\":{\"id\":\"r1\"}}\n\n",
            "data: {\"type\":\"response.output_text.delta\",\"item_id\":\"m1\",\"delta\":\"hi\"}\n\n",
            "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r1\",\"usage\":{}}}\n\n",
        );
        // The ending arrived; the connection then breaks short of the
        // promised length, so the next read errors.
        let head = format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len() + 50);
        let _ = s.write_all(head.as_bytes()).await;
        let _ = s.write_all(body.as_bytes()).await;
        let _ = s.shutdown().await;
    });
    format!("http://{addr}")
}

/// A read error after the terminal event must not fail a finished reply:
/// the provider said the reply was complete, and a broken read after that
/// is noise, not a failure.
#[tokio::test]
async fn a_read_error_after_the_ending_does_not_fail_the_reply() {
    let base = responses_completed_then_broken_read_server().await;
    let h = ResponsesHandler::new("m", &base, vec![], false);
    let client = shared_client();
    let mut s = h.stream(&client, &[ChatMessage::user("hi")], None, &Kwargs::new()).await.unwrap();
    let mut err = None;
    let mut text = String::new();
    while let Some(c) = s.next().await {
        match c {
            Ok(chunk) => {
                for ch in chunk.choices {
                    if let Some(t) = ch.delta.content {
                        text.push_str(&t);
                    }
                }
            }
            Err(e) => {
                err = Some(e);
                break;
            }
        }
    }
    assert!(err.is_none(), "the finished reply was failed by a read error: {err:?}");
    assert_eq!(text, "hi");
}

/// Local SSE server: a Responses stream whose response is cancelled.
async fn responses_cancelled_server() -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut s, _) = l.accept().await.unwrap();
        let mut buf = vec![0u8; 65536];
        let _ = s.read(&mut buf).await;
        let body = concat!(
            "data: {\"type\":\"response.created\",\"response\":{\"id\":\"r1\"}}\n\n",
            "data: {\"type\":\"response.cancelled\",\"response\":{\"id\":\"r1\",\"error\":{\"code\":\"cancelled\",\"message\":\"the user cancelled\"}}}\n\n",
        );
        let head = format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
        let _ = s.write_all(head.as_bytes()).await;
        let _ = s.write_all(body.as_bytes()).await;
        let _ = s.shutdown().await;
    });
    format!("http://{addr}")
}

/// `response.cancelled` is a failure like `response.failed`, not a cut
/// stream: the turn ends on the provider's error instead of retrying a
/// stream that never had its ending.
#[tokio::test]
async fn a_cancelled_response_ends_as_the_providers_error() {
    let base = responses_cancelled_server().await;
    let h = ResponsesHandler::new("m", &base, vec![], false);
    let client = shared_client();
    let mut s = h.stream(&client, &[ChatMessage::user("hi")], None, &Kwargs::new()).await.unwrap();
    let mut err = None;
    while let Some(c) = s.next().await {
        if let Err(e) = c {
            err = Some(e);
            break;
        }
    }
    let e = err.expect("a cancelled response ended without an error");
    assert!(matches!(e, ProviderError::Http { status: 400, .. }), "{e:?}");
    assert!(e.to_string().contains("the user cancelled"), "{e}");
}

/// Local SSE server: a Chat Completions stream whose server never sends the
/// `[DONE]` ending (a local server that omits it).
async fn completions_no_done_server() -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut s, _) = l.accept().await.unwrap();
        let mut buf = vec![0u8; 65536];
        let _ = s.read(&mut buf).await;
        let body = "data: {\"id\":\"c\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"hi\"},\"finish_reason\":\"stop\"}]}\n\n";
        let head = format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
        let _ = s.write_all(head.as_bytes()).await;
        let _ = s.write_all(body.as_bytes()).await;
        let _ = s.shutdown().await;
    });
    format!("http://{addr}")
}

/// Chat Completions stays lenient: a local server that never sends `[DONE]`
/// still delivers its reply, so the D5 terminal-event rule does not apply
/// here (it would fail every reply from such a server).
#[tokio::test]
async fn no_terminal_event_chat_completions_stays_lenient() {
    let base = completions_no_done_server().await;
    let h = CompletionsHandler::new("m", &base, vec![], CompletionsDialect::OpenAi);
    let client = shared_client();
    let mut s = h.stream(&client, &[ChatMessage::user("hi")], None, &Kwargs::new()).await.unwrap();
    let mut chunks = 0;
    let mut err = None;
    while let Some(c) = s.next().await {
        match c {
            Ok(_) => chunks += 1,
            Err(e) => {
                err = Some(e);
                break;
            }
        }
    }
    assert!(err.is_none(), "a server without [DONE] must still work: {err:?}");
    assert!(chunks > 0, "the reply was dropped");
}

/// Local SSE server: records request heads, answers with a Codex-style
/// stream and a sticky `x-codex-turn-state` header.
async fn codex_server(turn: &'static str) -> (String, Arc<Mutex<Vec<String>>>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let seen: Arc<Mutex<Vec<String>>> = Default::default();
    let seen2 = seen.clone();
    tokio::spawn(async move {
        let mut n = 0;
        loop {
            let (mut s, _) = l.accept().await.unwrap();
            let mut buf = vec![0u8; 65536];
            let mut got = 0;
            loop {
                let k = s.read(&mut buf[got..]).await.unwrap();
                got += k;
                let text = String::from_utf8_lossy(&buf[..got]).to_string();
                if let Some(h) = text.find("\r\n\r\n") {
                    let cl: usize = text[..h].lines().find_map(|l| l.to_lowercase().strip_prefix("content-length: ").map(|v| v.trim().parse().unwrap())).unwrap_or(0);
                    if got >= h + 4 + cl || k == 0 {
                        seen2.lock().unwrap().push(text);
                        break;
                    }
                }
            }
            n += 1;
            let body = concat!(
                "data: {\"type\":\"response.created\",\"response\":{\"id\":\"r1\"}}\n\n",
                "data: {\"type\":\"response.output_item.added\",\"output_index\":0,\"item\":{\"type\":\"function_call\",\"id\":\"fc\",\"call_id\":\"c1\",\"name\":\"read\"}}\n\n",
                "data: {\"type\":\"response.function_call_arguments.delta\",\"item_id\":\"fc\",\"output_index\":0,\"delta\":\"{\\\"p\\\":\"}\n\n",
                "data: {\"type\":\"response.function_call_arguments.delta\",\"item_id\":\"fc\",\"output_index\":0,\"delta\":\"1}\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":3,\"output_tokens\":2,\"total_tokens\":5}}}\n\n",
            );
            let ts = format!("{turn}-{n}");
            let head = format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nx-codex-turn-state: {ts}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
            s.write_all(head.as_bytes()).await.unwrap();
            s.write_all(body.as_bytes()).await.unwrap();
            let _ = s.shutdown().await;
        }
    });
    (format!("http://{addr}"), seen)
}

#[tokio::test]
async fn codex_turn_state_and_stream_assembly() {
    let (base, seen) = codex_server("tok").await;
    let turn = Arc::new(CodexTurn { turn_state: Default::default(), supports_reasoning_summary: true });
    let mut h = ResponsesHandler::new("gpt-5.4", &base, vec![("Authorization".into(), "Bearer t".into())], false);
    h.flavor = Flavor::Codex(turn.clone());
    let client = shared_client();
    let mut kw = Kwargs::new();
    kw.insert("session_id".into(), json!("s1"));
    // Turn start: no sticky token sent; the first response's is captured.
    let msg = h.chat(&client, &[ChatMessage::system("sys"), ChatMessage::user("hi")], None, &kw, Some("gpt-5.4")).await.unwrap();
    let tc = &msg.tool_calls.as_ref().unwrap()[0];
    assert_eq!((tc.id.as_str(), tc.function.name.as_str(), tc.function.arguments.as_str()), ("c1", "read", "{\"p\":1}"));
    assert_eq!(msg.meta.extra.as_ref().unwrap()["usage"]["output"], 2);
    assert_eq!(turn.turn_state.lock().unwrap().as_deref(), Some("tok-1"));
    // Continuing the turn (tool result last): token echoed and not overwritten.
    let cont = vec![ChatMessage::user("hi"), ChatMessage::Assistant(msg.clone()), ChatMessage::tool("c1", Some("read".into()), "ok")];
    let s = h.stream(&client, &cont, None, &kw).await.unwrap();
    let _: Vec<_> = s.collect().await;
    assert_eq!(turn.turn_state.lock().unwrap().as_deref(), Some("tok-1"));
    // New user turn: token dropped, a fresh one captured.
    let s = h.stream(&client, &[ChatMessage::user("next")], None, &kw).await.unwrap();
    let _: Vec<_> = s.collect().await;
    assert_eq!(turn.turn_state.lock().unwrap().as_deref(), Some("tok-3"));
    let reqs = seen.lock().unwrap().clone();
    let has = |i: usize, h: &str| reqs[i].to_lowercase().contains(&h.to_lowercase());
    assert!(!has(0, "x-codex-turn-state") && has(1, "x-codex-turn-state: tok-1") && !has(2, "x-codex-turn-state"));
    assert!(has(0, "session-id: s1") && has(0, "x-codex-routing-hint: model=gpt-5.4"));
    assert!(reqs[0].contains("\"instructions\":\"sys\"") && reqs[0].contains("\"prompt_cache_key\":\"s1\""));
}

/// The Responses API takes text parts only in a function_call_output: a tool
/// result carrying an image must arrive as its text, not as input_image parts.
#[test]
fn responses_tool_output_is_text_only_even_with_images() {
    let h = ResponsesHandler::new("m", "http://127.0.0.1:1", vec![], false);
    let image = ContentBlock::ImageData { data: "QUJD".into(), media_type: "image/png".into() };
    let msgs = vec![ChatMessage::Tool {
        content: Some("see image".into()),
        tool_call_id: "c1".into(),
        name: Some("read".into()),
        parts: Some(vec![ContentBlock::text("see image"), image]),
        meta: Default::default(),
    }];
    let out = h.convert_messages(&msgs);
    assert_eq!(out[0], json!({"type": "function_call_output", "call_id": "c1", "output": "see image"}));
    // All-text parts keep their input_text shape.
    let msgs =
        vec![ChatMessage::Tool { content: None, tool_call_id: "c2".into(), name: Some("read".into()), parts: Some(vec![ContentBlock::text("ok")]), meta: Default::default() }];
    let out = h.convert_messages(&msgs);
    assert_eq!(out[0]["output"], json!([{"type": "input_text", "text": "ok"}]));
}

fn off_kw() -> Kwargs {
    [("thinking_level".to_string(), json!("none"))].into_iter().collect()
}

/// A model nobody has listed yet gets the current API's rules: OpenAI's own
/// models from GPT-6 on reject `reasoning effort: none`, so Off sends `low`;
/// the older models that take `none` are the listed exception, and other
/// OpenAI-compatible servers keep `none`.
#[test]
fn off_on_an_unlisted_openai_model_sends_the_lowest_effort() {
    let msgs = [ChatMessage::user("x")];
    let chat = |model: &str, base: &str| CompletionsHandler::new(model, base, vec![], CompletionsDialect::OpenAi).build_request(&msgs, None, false, &off_kw());
    assert_eq!(chat("gpt-9-zeta", "https://api.openai.com/v1")["reasoning_effort"], "low");
    assert_eq!(chat("gpt-5-legacy-made-up", "https://api.openai.com/v1")["reasoning_effort"], "none");
    assert_eq!(chat("gpt-9-zeta", "https://openrouter.ai/api/v1")["reasoning_effort"], "none");
    let responses = |base: &str| ResponsesHandler::new("gpt-9-zeta", base, vec![], false).build_request(&msgs, None, false, &off_kw());
    assert_eq!(responses("https://api.openai.com/v1")["reasoning"], json!({"effort": "low"}));
    assert_eq!(responses("https://opencode.ai/zen/v1")["reasoning"], json!({"effort": "none"}));
    let mut codex = ResponsesHandler::new("gpt-9-zeta", "https://chatgpt.com/backend-api/codex", vec![], true);
    codex.flavor = Flavor::Codex(Arc::new(CodexTurn::default()));
    assert_eq!(codex.build_request(&msgs, None, false, &off_kw())["reasoning"], json!({"effort": "low"}));
}

/// xAI refuses `none` on every model but grok-4.3, so Off on a model with no
/// listed levels sends no effort.
#[test]
fn off_on_xai_leaves_the_effort_out_except_for_grok_4_3() {
    let msgs = [ChatMessage::user("x")];
    for base in ["https://api.grok.com/v1", "https://cli-chat-proxy.grok.com/v1"] {
        let chat = |model: &str| CompletionsHandler::new(model, base, vec![], CompletionsDialect::OpenAi).build_request(&msgs, None, false, &off_kw());
        let responses = |model: &str| ResponsesHandler::new(model, base, vec![], false).build_request(&msgs, None, false, &off_kw());
        assert!(chat("grok-9-zeta").get("reasoning_effort").is_none());
        assert!(responses("grok-9-zeta").get("reasoning").is_none());
        assert_eq!(chat("grok-4.3")["reasoning_effort"], "none");
        assert_eq!(responses("grok-4.3")["reasoning"], json!({"effort": "none"}));
    }
}

/// A PDF from `read` goes out as a file part; an image part with a PDF data
/// URL is refused.
#[test]
fn a_pdf_part_is_sent_as_a_file() {
    let parts = [ContentBlock::ImageData { data: "JVBERi0=".into(), media_type: "application/pdf".into() }];
    assert_eq!(oai_parts(&parts)[0], json!({"type": "file", "file": {"filename": "document.pdf", "file_data": "data:application/pdf;base64,JVBERi0="}}));
    assert_eq!(responses::resp_parts(&parts)[0], json!({"type": "input_file", "filename": "document.pdf", "file_data": "data:application/pdf;base64,JVBERi0="}));
}

/// An output item type this code does not know (a new hosted tool, say) is
/// skipped, streamed or not, and the text around it still arrives.
#[test]
fn unknown_responses_output_items_are_skipped() {
    let h = ResponsesHandler::new("m", "https://api.openai.com/v1", vec![], false);
    let data = json!({"output": [
        {"type": "future_tool_call", "id": "x1", "payload": {"a": 1}},
        {"type": "message", "content": [{"type": "output_text", "text": "done"}]},
    ]});
    let a = h.parse_response(&data, None);
    assert_eq!(a.content.as_deref(), Some("done"));
    assert!(a.tool_calls.is_none());

    let mut p = ResponsesStreamParser::new("m".into());
    let mut all = vec![];
    all.extend(p.feed(&json!({"type": "response.output_item.added", "output_index": 0, "item": {"type": "future_tool_call", "id": "x1"}}), "").unwrap());
    all.extend(p.feed(&json!({"type": "response.future_tool_call.delta", "item_id": "x1", "delta": "?"}), "").unwrap());
    all.extend(p.feed(&json!({"type": "response.output_item.done", "output_index": 0, "item": {"type": "future_tool_call", "id": "x1"}}), "").unwrap());
    all.extend(p.feed(&json!({"type": "response.output_text.delta", "item_id": "msg_1", "delta": "done"}), "").unwrap());
    assert_eq!(streamed_text(&all), "done");
    assert!(all.iter().all(|c| c.choices.iter().all(|ch| ch.delta.tool_calls.is_none())));
}

/// Cloudflare Workers AI (Kimi and others) streams its thinking in a
/// `reasoning` field; it reaches the reasoning text, not the reply.
#[test]
fn a_reasoning_field_is_read_as_reasoning() {
    let chunk = parse_stream_chunk_ext(&json!({"id": "c1", "choices": [{"index": 0, "delta": {"reasoning": "think"}}]}), false).unwrap();
    assert_eq!(chunk.choices[0].delta.reasoning_content.as_deref(), Some("think"));
    assert_eq!(chunk.choices[0].delta.content, None);
    let h = h(CompletionsDialect::OpenAi);
    let a = h.parse_response(&json!({"choices": [{"message": {"content": "hi", "reasoning": "think"}}]}), None);
    assert_eq!((a.content.as_deref(), a.reasoning_content.as_deref()), (Some("hi"), Some("think")));
}

/// Gateways report a failure inside a stream with the HTTP status as `code`,
/// as a number or as text; the turn retries by that status.
#[test]
fn an_error_event_keeps_the_status_its_code_or_type_names() {
    let status = |error: Value| match responses::response_failed(&json!({"error": error}), "") {
        ProviderError::Http { status, .. } => status,
        e => panic!("{e:?}"),
    };
    for (error, want) in [
        (json!({"code": 502, "message": "bad gateway"}), 502),
        (json!({"code": 429}), 429),
        (json!({"code": "503"}), 503),
        (json!({"code": 404}), 404),
        (json!({"code": 200}), 400),
        (json!({"code": 1301}), 400),
        (json!({"type": "server_error"}), 500),
        (json!({"type": "api_error", "code": null}), 500),
        (json!({"type": "overloaded_error"}), 503),
        (json!({"type": "rate_limit_error"}), 429),
        (json!({"type": "server_error", "code": 400}), 400),
        // Text codes, as before.
        (json!({"code": "server_is_overloaded"}), 503),
        (json!({"code": "rate_limit_exceeded"}), 429),
        (json!({"code": "invalid_prompt"}), 400),
        (json!({"type": "invalid_request_error"}), 400),
    ] {
        assert_eq!(status(error.clone()), want, "{error}");
    }
}
