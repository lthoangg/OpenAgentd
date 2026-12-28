use appv3_jsplugin::{JsPlugin, Mode, Target};
use appv3_providers::js_plugin::provider_error;

#[test]
fn plugin_failure_distinguishes_null_allocation_and_output_encoding() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("failure.ts");
    std::fs::write(
        &path,
        r#"
        export function empty() { throw null; }
        export function allocation() { throw new InternalError('out of memory'); }
        export function cycle() { const v = {}; v.self = v; return v; }
    "#,
    )
    .unwrap();
    let plugin = JsPlugin::load(&path).unwrap();
    for (method, expected) in [("empty", "plugin threw null"), ("allocation", "plugin execution: out of memory"), ("cycle", "plugin result serialization failed")] {
        let error = plugin.call_blocking(&Target::export(""), method, &[], Mode::Value).unwrap_err();
        assert_eq!(provider_error(error).to_string(), expected);
    }
}
