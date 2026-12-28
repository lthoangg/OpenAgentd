//! A large multimodal history crossing the real JS bridge, with no network.
use appv3_jsplugin::{JsPlugin, Mode, Target};
use appv3_providers::{
    plugin_json::{bound_plugin_images, messages_to_json},
    ChatMessage, ContentBlock,
};
use serde_json::json;

#[test]
fn image_history_probe() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("probe.ts");
    std::fs::write(&path, "export function transformInput(call) { return { messages: call.messages }; }").unwrap();
    let plugin = JsPlugin::load(&path).unwrap();
    let image = ContentBlock::ImageData { data: "A".repeat(1_000_000).into(), media_type: "image/png".into() };
    let mut messages = vec![ChatMessage::user("Inspect images")];
    for i in 0..120 {
        messages.push(ChatMessage::Tool { content: Some("ảnh".into()), name: None, tool_call_id: i.to_string(), meta: Default::default(), parts: Some(vec![image.clone()]) });
    }
    bound_plugin_images(&mut messages).unwrap();
    let mut call = json!({"stream":true});
    call["messages"] = messages_to_json(&messages);
    let result = plugin.call_blocking(&Target::export(""), "transformInput", std::slice::from_ref(&call), Mode::Value).unwrap();
    let output = &result.value["messages"];
    assert!(output == &call["messages"]);
    assert_eq!(output[87]["parts"][0]["type"], "text");
    assert_eq!(output[88]["parts"][0]["type"], "image_data");
    assert_eq!(output[120]["tool_call_id"], "119");
}
