use super::*;

#[test]
fn request_sends_one_content_type() {
    let p = AnthropicProvider::new("k", "claude-x", "http://127.0.0.1:1", Kwargs::new()).unwrap();
    let req = p.request("http://127.0.0.1:1/v1/messages", &json!({})).build().unwrap();
    assert_eq!(req.headers().get_all(reqwest::header::CONTENT_TYPE).iter().count(), 1);
}

#[test]
fn split_merges_tool_results_and_marks_cache() {
    let msgs = vec![
        ChatMessage::system("sys"),
        ChatMessage::user("hi"),
        ChatMessage::Assistant(AssistantMessage { tool_calls: Some(vec![ToolCall::new("t1", "a", "{\"x\":1}"), ToolCall::new("t2", "b", "")]), ..Default::default() }),
        ChatMessage::tool("t1", None, "ok"),
        ChatMessage::tool("t2", None, "Error: bad"),
    ];
    let (sys, out) = split_messages(&msgs);
    assert_eq!(sys.unwrap()[0]["cache_control"]["type"], "ephemeral");
    assert_eq!(out.len(), 3);
    assert_eq!(out[1]["content"][0]["input"], json!({"x": 1}));
    let results = out[2]["content"].as_array().unwrap();
    assert_eq!(results.len(), 2);
    assert_eq!(results[1]["is_error"], true);
    assert_eq!(results[1]["cache_control"]["type"], "ephemeral");
}

fn count_cache_marks(v: &Value) -> usize {
    match v {
        Value::Object(o) => o.contains_key("cache_control") as usize + o.values().map(count_cache_marks).sum::<usize>(),
        Value::Array(a) => a.iter().map(count_cache_marks).sum(),
        _ => 0,
    }
}

/// The tools come first in the cached prefix, so a mark on the last one lets
/// a new session read them from the cache even when its system text differs.
#[test]
fn the_last_tool_ends_a_cached_prefix_of_its_own() {
    let tool = |name: &str| json!({"type": "function", "function": {"name": name, "description": "d", "parameters": {"type": "object", "properties": {"q": {"type": "string"}}}}});
    let tools = [tool("read"), tool("shell")];
    let p = AnthropicProvider::new("k", "claude-x", "https://api.anthropic.com", Kwargs::new()).unwrap();
    let body = |system: &str, user: &str| p.payload(&[ChatMessage::system(system), ChatMessage::user(user)], Some(&tools), &Kwargs::new());

    let first = body("header for chat one", "hi");
    assert!(first["tools"][0].get("cache_control").is_none(), "only the last tool is marked: {}", first["tools"]);
    assert_eq!(first["tools"][1]["cache_control"], json!({"type": "ephemeral"}));
    assert!(count_cache_marks(&first) <= 4, "the API refuses more than four marks");
    assert_eq!(first["tools"], body("header for chat two", "bye")["tools"], "the tools prefix does not depend on the conversation");

    let without = p.payload(&[ChatMessage::user("hi")], None, &Kwargs::new());
    assert!(without.get("tools").is_none());
}

/// Current Claude models reject sampling settings alongside thinking, and
/// later API versions drop them: a kwarg that asks for one is not sent.
#[test]
fn no_request_sends_sampling_settings() {
    let kw: Kwargs = [("temperature", json!(0.2)), ("top_p", json!(0.9)), ("top_k", json!(40))].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
    for level in [None, Some("none"), Some("high")] {
        let mut kw = kw.clone();
        if let Some(l) = level {
            kw.insert("thinking_level".into(), json!(l));
        }
        let p = AnthropicProvider::new("k", "claude-made-up-9", "https://api.anthropic.com", Kwargs::new()).unwrap();
        let body = p.payload(&[ChatMessage::user("hi")], None, &kw);
        for key in ["temperature", "top_p", "top_k"] {
            assert!(body.get(key).is_none(), "{key} sent with thinking {level:?}: {body}");
        }
    }
}

/// A PDF the `read` tool returned goes out as a `document` block; an
/// `image` block with a PDF media type is refused by the API.
#[test]
fn a_pdf_in_a_tool_result_is_a_document_block() {
    let pdf = ContentBlock::ImageData { data: "JVBERi0=".into(), media_type: "application/pdf".into() };
    let png = ContentBlock::ImageData { data: "iVBORw0=".into(), media_type: "image/png".into() };
    let blocks = image_blocks(&[pdf, png]);
    assert_eq!(blocks[0], json!({"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": "JVBERi0="}}));
    assert_eq!(blocks[1]["type"], "image");
}

#[test]
fn streamed_text_appends_onto_the_raw_block() {
    let mut block = json!({"type": "thinking", "thinking": "", "signature": ""});
    for part in ["Let ", "me ", "think."] {
        append_block_text(&mut block, "thinking", part);
    }
    append_block_text(&mut block, "signature", "sig");
    assert_eq!(block, json!({"type": "thinking", "thinking": "Let me think.", "signature": "sig"}));

    // A field the start event did not create starts empty.
    let mut text = json!({"type": "text"});
    append_block_text(&mut text, "text", "hi");
    assert_eq!(text["text"], "hi");
}

/// A Messages stream that ends before `message_stop` is a cut connection,
/// not a finished reply: it ends as a cut stream of its own kind (D5), so
/// the partial reply is not kept and the retry treats it as the stream's
/// own failure, not a transport one. Bedrock feeds the same loop and sends
/// `message_stop`, so it is unaffected.
#[tokio::test]
async fn no_terminal_event_anthropic_cut_stream() {
    let p = AnthropicProvider::new("k", "claude-x", "https://api.anthropic.com", Kwargs::new()).unwrap();
    let lines = futures::stream::iter(vec![
        Ok("data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":1}}}".to_string()),
        Ok("data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}".to_string()),
        Ok("data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"hi\"}}".to_string()),
        // no message_stop: the connection cut
    ]);
    let mut s = p.stream_lines(lines).unwrap();
    let mut err = None;
    while let Some(c) = s.next().await {
        if let Err(e) = c {
            err = Some(e);
            break;
        }
    }
    let e = err.expect("a cut Messages stream ended without an error");
    assert!(matches!(e, ProviderError::StreamCut(_)), "{e:?}");
}

/// A read error after `message_stop` must not fail a finished reply: the
/// provider said the reply was complete, and a broken read after that is
/// noise, not a failure.
#[tokio::test]
async fn a_read_error_after_the_ending_does_not_fail_the_reply() {
    let p = AnthropicProvider::new("k", "claude-x", "https://api.anthropic.com", Kwargs::new()).unwrap();
    let lines = futures::stream::iter(vec![
        Ok::<String, ProviderError>("data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":1}}}".to_string()),
        Ok("data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}".to_string()),
        Ok("data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"hi\"}}".to_string()),
        Ok("data: {\"type\":\"message_stop\"}".to_string()),
        // The connection breaks after the ending: the next read errors.
        Err(ProviderError::Network("connection reset after message_stop".into())),
    ]);
    let mut s = p.stream_lines(lines).unwrap();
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

/// Thinking blocks are bound to the conversation before them; one whose
/// prefix changed (a system prompt or tool edit, a summary) fails the
/// request. The beta header is what lets the setting be sent at all.
#[test]
fn the_binding_setting_goes_with_the_beta_header() {
    let kw: Kwargs = [("thinking_level".to_string(), json!("high"))].into_iter().collect();
    let p = AnthropicProvider::new("k", "claude-opus-5-5", ANTHROPIC_API_BASE, Kwargs::new()).unwrap();
    let body = p.payload(&[ChatMessage::user("hi")], None, &kw);
    assert_eq!(body["thinking"]["block_binding"], json!({"prefix_mismatch_behavior": "error"}));
    let req = p.request("http://127.0.0.1:9/v1/messages", &body).build().unwrap();
    assert_eq!(req.headers().get("anthropic-beta").unwrap(), THINKING_BINDING_BETA);

    // A proxy (OpenCode, a custom base URL) is not sent the beta setting.
    let proxy = AnthropicProvider::new("k", "claude-opus-5-5", "http://127.0.0.1:9", Kwargs::new()).unwrap();
    assert!(proxy.payload(&[ChatMessage::user("hi")], None, &kw)["thinking"].get("block_binding").is_none());

    // Budget thinking (a model that predates adaptive) takes no binding setting.
    let old = AnthropicProvider::new("k", "claude-sonnet-4-5", ANTHROPIC_API_BASE, Kwargs::new()).unwrap();
    let body = old.payload(&[ChatMessage::user("hi")], None, &kw);
    assert!(body["thinking"].get("block_binding").is_none());
}

/// A conversation the API has not refused yet asks for `"error"`: the 400
/// is the signal that says this conversation may drop a stale block.
/// Sending `"drop_block"` up front hides those refusals (the API's own
/// guidance: do not send it on every conversation).
#[test]
fn a_fresh_conversation_asks_the_api_to_error_on_a_stale_block() {
    let kw: Kwargs = [("thinking_level".to_string(), json!("high"))].into_iter().collect();
    let p = AnthropicProvider::new("k", "claude-opus-5-5", ANTHROPIC_API_BASE, Kwargs::new()).unwrap();
    let body = p.payload(&[ChatMessage::user("hi")], None, &kw);
    assert_eq!(body["thinking"]["block_binding"], json!({"prefix_mismatch_behavior": "error"}));
}

/// One retry after the API refused a stale thinking block: that attempt
/// asks for `"drop_block"` so the turn can finish without the block.
#[test]
fn a_refused_conversation_drops_the_block_on_its_retry() {
    let p = AnthropicProvider::new("k", "claude-opus-5-5", ANTHROPIC_API_BASE, Kwargs::new()).unwrap();
    let mut kw = kw_str_only("high");
    kw.insert("anthropic_drop_stale_thinking".into(), json!(true));
    let body = p.payload(&[ChatMessage::user("hi")], None, &kw);
    assert_eq!(body["thinking"]["block_binding"], json!({"prefix_mismatch_behavior": "drop_block"}));
    // The first attempt of the same conversation asks for the refusal, so
    // the retry is what differs.
    let first = p.payload(&[ChatMessage::user("hi")], None, &kw_str_only("high"));
    assert_eq!(first["thinking"]["block_binding"], json!({"prefix_mismatch_behavior": "error"}));
}

fn kw_str_only(level: &str) -> Kwargs {
    [("thinking_level".to_string(), json!(level))].into_iter().collect()
}

/// Thinking off makes the binding setting a 400 on every model, so a
/// conversation that turned thinking off sends neither value.
#[test]
fn thinking_off_sends_no_binding_setting() {
    for level in ["none", "off"] {
        let kw: Kwargs = [("thinking_level".to_string(), json!(level))].into_iter().collect();
        let p = AnthropicProvider::new("k", "claude-opus-5-5", ANTHROPIC_API_BASE, Kwargs::new()).unwrap();
        let body = p.payload(&[ChatMessage::user("hi")], None, &kw);
        assert!(body["thinking"].get("block_binding").is_none(), "{level}: {body}");
    }
}

/// The binding beta goes on every Anthropic request, even one with no
/// binding value (a model without adaptive thinking): it makes the response
/// report the blocks the API dropped or let through, and does not change
/// what the model receives.
#[test]
fn the_binding_beta_goes_on_a_request_with_no_binding_setting() {
    let p = AnthropicProvider::new("k", "claude-sonnet-4-5", ANTHROPIC_API_BASE, Kwargs::new()).unwrap();
    let body = p.payload(&[ChatMessage::user("hi")], None, &Kwargs::new());
    assert!(body["thinking"].get("block_binding").is_none());
    let req = p.request("http://127.0.0.1:9/v1/messages", &body).build().unwrap();
    assert_eq!(req.headers().get("anthropic-beta").unwrap(), THINKING_BINDING_BETA);
}

/// A response carries the blocks the API dropped or let through after the
/// conversation prefix changed; a `thinking_mismatch_allowed` entry is the
/// silent edit this app would otherwise never see.
#[test]
fn the_response_reports_which_thinking_blocks_were_moved() {
    let data = json!({
        "content": [{"type": "text", "text": "ok"}],
        "input_transformations": [
            {"type": "thinking_mismatch_allowed", "path": "messages.1.content.0", "reason": "prefix_binding_mismatch"},
            {"type": "thinking_dropped", "path": "messages.1.content.2", "reason": "prefix_binding_mismatch"}
        ]
    });
    assert_eq!(
        input_transformations(&data),
        vec![
            ("thinking_mismatch_allowed".to_string(), "messages.1.content.0".to_string(), "prefix_binding_mismatch".to_string()),
            ("thinking_dropped".to_string(), "messages.1.content.2".to_string(), "prefix_binding_mismatch".to_string())
        ]
    );
    // A response with nothing moved carries no entries.
    assert!(input_transformations(&json!({"content": []})).is_empty());
}

/// The retry is for this refusal and nothing else: a 400 about a tool
/// schema or an over-long prompt would fail the same way again.
#[test]
fn only_the_stale_thinking_refusal_earns_the_retry() {
    let refusal = ProviderError::http(400, "https://api.anthropic.com/v1/messages", r#"{"type":"error","error":{"type":"invalid_request_error","message":"messages.8.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation."}}"#.into(), vec![]);
    assert!(is_stale_thinking_refusal(&refusal));
    // The same message arriving as a stream error.
    let streamed = stream_error(
        &json!({"type": "error", "error": {"type": "invalid_request_error", "message": "The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to \"drop_block\"."}}),
        "{}",
    );
    assert!(is_stale_thinking_refusal(&streamed));
    for body in [
        r#"{"type":"error","error":{"type":"invalid_request_error","message":"tools.0.input_schema: too large"}}"#,
        r#"{"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long"}}"#,
    ] {
        let e = ProviderError::http(400, "https://api.anthropic.com/v1/messages", body.into(), vec![]);
        assert!(!is_stale_thinking_refusal(&e), "{body}");
    }
    // A 401 carrying the same words is not a refusal to retry.
    let unauth = ProviderError::http(401, "https://api.anthropic.com/v1/messages", "bound to a different conversation".into(), vec![]);
    assert!(!is_stale_thinking_refusal(&unauth));
}

/// The OAuth plugin sends its own betas; the binding beta joins them.
#[test]
fn binding_beta_joins_the_betas_a_plugin_already_sends() {
    let kw: Kwargs = [("thinking_level".to_string(), json!("high"))].into_iter().collect();
    let extra = [("anthropic-beta".to_string(), "oauth-2025-04-20,interleaved-thinking-2025-05-14".to_string())];
    let p = AnthropicProvider::with_options("k", "claude-fable-5-2", ANTHROPIC_API_BASE, Kwargs::new(), &extra, false, true, None).unwrap();
    let body = p.payload(&[ChatMessage::user("hi")], None, &kw);
    let req = p.request("http://127.0.0.1:9/v1/messages", &body).build().unwrap();
    let betas: Vec<_> = req.headers().get_all("anthropic-beta").iter().map(|v| v.to_str().unwrap().to_string()).collect();
    assert_eq!(betas, [format!("oauth-2025-04-20,interleaved-thinking-2025-05-14,{THINKING_BINDING_BETA}")]);
}

#[test]
fn tool_use_input_becomes_compact_utf8_arguments() {
    let p = AnthropicProvider::new("k", "claude-sonnet-4-5", "http://127.0.0.1:9", Kwargs::new()).unwrap();
    let msg = p.parse_response(&json!({"content": [{"type": "tool_use", "id": "t1", "name": "patch", "input": {"note": "Cài đặt ✓", "n": 1}}]}));
    assert_eq!(msg.tool_calls.unwrap()[0].function.arguments, r#"{"note":"Cài đặt ✓","n":1}"#);
}

#[test]
fn refusal_message_delta_carries_stop_details() {
    let details = json!({"type": "refusal", "category": "cyber", "explanation": "Declined."});
    let on_delta = json!({"type": "message_delta", "delta": {"stop_reason": "refusal", "stop_details": details}});
    assert_eq!(stop_details(&on_delta), Some(details.clone()));
    let top_level = json!({"type": "message_delta", "delta": {"stop_reason": "refusal"}, "stop_details": details});
    assert_eq!(stop_details(&top_level), Some(details));
    // Category and explanation may be null; the object still comes through.
    let nulls = json!({"delta": {"stop_details": {"type": "refusal", "category": null, "explanation": null}}});
    assert_eq!(stop_details(&nulls).unwrap()["type"], "refusal");
    assert_eq!(stop_details(&json!({"delta": {"stop_reason": "end_turn", "stop_details": null}})), None);
}

/// A file whose text starts with "Error:" was read fine, and the row says so.
#[test]
fn a_read_is_not_judged_by_its_text_on_the_wire() {
    let mut row = ChatMessage::tool("t1", None, "Error: in the file");
    row.meta_mut().extra = json!({ crate::TOOL_FAILED_KEY: false }).as_object().cloned();
    let call = ChatMessage::Assistant(AssistantMessage { tool_calls: Some(vec![ToolCall::new("t1", "read", "{}")]), ..Default::default() });
    let (_, out) = split_messages(&[ChatMessage::user("hi"), call, row]);
    assert!(out[2]["content"][0].get("is_error").is_none(), "{}", out[2]);
}
