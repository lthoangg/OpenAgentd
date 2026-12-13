//! What a `preview` call may say: its arguments, checked and turned into
//! the page commands the in-page inspector runs.

use serde_json::{json, Map, Value};
use std::time::Duration;

pub(super) const DEFAULT_LIMIT: usize = 200;
pub(super) const MAX_LIMIT: usize = 500;
const COMMAND_TIMEOUT: Duration = Duration::from_secs(10);
pub(super) const MAX_WAIT_MS: u64 = 10_000;
pub(super) const PAGE_ACTIONS: [&str; 8] = ["snapshot", "click", "fill", "press", "scroll", "navigate", "wait", "inspect"];
/// Screen sizes `open` takes (`device`).
pub(super) const DEVICES: [&str; 3] = ["phone", "tablet", "desktop"];
/// Which way up `open` lays a `device` out (`orientation`).
pub(super) const ORIENTATIONS: [&str; 2] = ["portrait", "landscape"];

pub(super) enum Target {
    Url(String),
    Path(String),
}

pub(super) enum Args {
    /// Load `target`, at the screen size `device` names when given, made
    /// tall or wide by `orientation` (none: the device's own way up).
    Open {
        target: Target,
        device: Option<&'static str>,
        orientation: Option<&'static str>,
    },
    Logs {
        target: Option<Target>,
        errors_only: bool,
        limit: usize,
        clear: bool,
    },
    /// A command for the page's inspector.
    Page {
        target: Option<Target>,
        command: Value,
        timeout: Duration,
    },
    /// Let go of the page at `target` (every page this session holds without one).
    Close(Option<Target>),
}

fn str_arg(args: &Value, key: &str) -> Result<Option<String>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if s.trim().is_empty() => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.trim().to_string())),
        Some(_) => Err(format!("{key}: Input should be a valid string")),
    }
}

pub(super) fn parse_args(args: &Value) -> Result<Args, Vec<String>> {
    let url = str_arg(args, "url").map_err(|e| vec![e])?;
    let path = str_arg(args, "path").map_err(|e| vec![e])?;
    let target = match (url, path) {
        (Some(_), Some(_)) => return Err(vec!["Give either url or path, not both".into()]),
        (Some(u), None) => Some(Target::Url(u)),
        (None, Some(p)) => Some(Target::Path(p)),
        (None, None) => None,
    };
    match args.get("action").and_then(Value::as_str) {
        Some("open") => {
            let target = target.ok_or_else(|| vec!["open needs a url or a path".to_string()])?;
            let device = match str_arg(args, "device").map_err(|e| vec![e])? {
                None => None,
                Some(d) => Some(*DEVICES.iter().find(|x| x.eq_ignore_ascii_case(&d)).ok_or_else(|| vec![format!("device: Input should be one of {}", DEVICES.join(", "))])?),
            };
            let orientation = match str_arg(args, "orientation").map_err(|e| vec![e])? {
                None => None,
                Some(o) => Some(
                    *ORIENTATIONS.iter().find(|x| x.eq_ignore_ascii_case(&o)).ok_or_else(|| vec![format!("orientation: Input should be one of {}", ORIENTATIONS.join(", "))])?,
                ),
            };
            if orientation.is_some() && device.is_none() {
                return Err(vec![format!("orientation needs a device ({}): without one the page fills the panel", DEVICES.join(", "))]);
            }
            Ok(Args::Open { target, device, orientation })
        }
        Some("logs") => {
            let errors_only = match args.get("level").and_then(Value::as_str) {
                None | Some("all") => false,
                Some("error") => true,
                Some(_) => return Err(vec!["level: Input should be 'error' or 'all'".into()]),
            };
            let limit = match args.get("limit") {
                None | Some(Value::Null) => DEFAULT_LIMIT,
                Some(v) => match v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())) {
                    Some(n) if n >= 1 => (n as usize).min(MAX_LIMIT),
                    _ => return Err(vec!["limit: Input should be a positive integer".into()]),
                },
            };
            let clear = args.get("clear").and_then(super::lax_bool).unwrap_or(false);
            Ok(Args::Logs { target, errors_only, limit, clear })
        }
        None => Err(vec!["action: Field required".into()]),
        Some("close") => Ok(Args::Close(target)),
        Some(action) if PAGE_ACTIONS.contains(&action) => page_command(action, args).map(|(command, timeout)| Args::Page { target, command, timeout }),
        _ => Err(vec![format!("action: Input should be 'open', 'close', 'logs', or one of {}", PAGE_ACTIONS.join(", "))]),
    }
}

/// The inspector command for a page action, and how long to wait for it.
fn page_command(action: &str, args: &Value) -> Result<(Value, Duration), Vec<String>> {
    let mut cmd = Map::new();
    cmd.insert("action".into(), json!(action));
    let one = |e: String| vec![e];
    let element_ref = str_arg(args, "ref").map_err(one)?;
    let selector = str_arg(args, "selector").map_err(one)?;
    let has_target = element_ref.is_some() || selector.is_some();
    if let Some(r) = element_ref {
        cmd.insert("ref".into(), json!(r));
    }
    if let Some(s) = selector {
        cmd.insert("selector".into(), json!(s));
    }
    let mut timeout = COMMAND_TIMEOUT;
    match action {
        "click" | "inspect" if !has_target => return Err(vec![format!("{action} needs a ref from the last snapshot or a selector")]),
        "fill" => {
            if !has_target {
                return Err(vec!["fill needs a ref from the last snapshot or a selector".into()]);
            }
            // An empty value clears the field, so it is not treated as missing.
            match args.get("value") {
                Some(Value::String(v)) => cmd.insert("value".into(), json!(v)),
                Some(Value::Bool(b)) => cmd.insert("value".into(), json!(b.to_string())),
                Some(Value::Number(n)) => cmd.insert("value".into(), json!(n.to_string())),
                _ => return Err(vec!["fill needs a value (string)".into()]),
            };
        }
        "press" => {
            let key = str_arg(args, "key").map_err(one)?.ok_or_else(|| vec!["press needs a key, such as Enter, Escape, or ArrowDown".to_string()])?;
            cmd.insert("key".into(), json!(key));
        }
        "navigate" => {
            // Models often send the destination as `url` or `path` (the
            // fields that name a page for the other actions): read it as the
            // destination, and the same field still picks the page.
            let to = match str_arg(args, "to").map_err(one)? {
                Some(to) => to,
                None => destination(str_arg(args, "url").map_err(one)?, str_arg(args, "path").map_err(one)?).ok_or_else(|| {
                    vec!["navigate needs to: a path such as /pricing, or back, forward, or reload. To load another address, call action 'open' with its url".to_string()]
                })?,
            };
            cmd.insert("to".into(), json!(to));
        }
        "scroll" => {
            if let Some(to) = str_arg(args, "to").map_err(one)? {
                if to != "top" && to != "bottom" {
                    return Err(vec!["to: for scroll, Input should be 'top' or 'bottom'".into()]);
                }
                cmd.insert("to".into(), json!(to));
            }
            match args.get("dy") {
                None | Some(Value::Null) => {}
                Some(v) => match v.as_f64() {
                    Some(dy) => {
                        cmd.insert("dy".into(), json!(dy));
                    }
                    None => return Err(vec!["dy: Input should be a number".into()]),
                },
            }
        }
        "wait" => {
            if let Some(text) = str_arg(args, "text").map_err(one)? {
                cmd.insert("text".into(), json!(text));
            }
            if args.get("gone").and_then(super::lax_bool).unwrap_or(false) {
                cmd.insert("gone".into(), json!(true));
            }
            let ms = match args.get("timeout_ms") {
                None | Some(Value::Null) => 5000,
                Some(v) => v.as_u64().ok_or_else(|| vec!["timeout_ms: Input should be a non-negative integer".to_string()])?.min(MAX_WAIT_MS),
            };
            cmd.insert("timeout_ms".into(), json!(ms));
            timeout = Duration::from_millis(ms) + Duration::from_secs(5);
        }
        _ => {}
    }
    Ok((Value::Object(cmd), timeout))
}

/// The served path (query and fragment kept) a `navigate` without `to` goes
/// to: that of `url`, or `path` made absolute.
fn destination(url: Option<String>, path: Option<String>) -> Option<String> {
    let rest = match (url, path) {
        (Some(u), _) => {
            let host_and_rest = u.split_once("://").map_or(u.as_str(), |(_, r)| r);
            host_and_rest.find(['/', '?', '#']).map_or("", |i| &host_and_rest[i..]).to_string()
        }
        (None, Some(p)) => p,
        (None, None) => return None,
    };
    Some(if rest.starts_with('/') { rest } else { format!("/{rest}") })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_arguments() {
        for bad in [
            json!({}),
            json!({"action": "shot"}),
            json!({"action": "open"}),
            json!({"action": "open", "url": "http://localhost:1", "path": "a.html"}),
            json!({"action": "logs", "level": "x"}),
            json!({"action": "logs", "limit": 0}),
            json!({"action": "open", "url": 5}),
            json!({"action": "click"}),
            json!({"action": "fill", "ref": "e1"}),
            json!({"action": "press"}),
            json!({"action": "navigate"}),
            json!({"action": "scroll", "to": "left"}),
            json!({"action": "scroll", "dy": "far"}),
            json!({"action": "wait", "timeout_ms": -1}),
            json!({"action": "inspect", "ref": 3}),
            json!({"action": "chain", "steps": [{"action": "snapshot"}]}),
            json!({"action": "open", "path": "a.html", "device": "watch"}),
            json!({"action": "open", "path": "a.html", "device": "phone", "orientation": "sideways"}),
            // Responsive (no device) follows the panel: it has no side to turn on.
            json!({"action": "open", "path": "a.html", "orientation": "landscape"}),
            // The user's own steps on a page are no longer handed to them.
            json!({"action": "handoff", "text": "Sign in"}),
        ] {
            assert!(parse_args(&bad).is_err(), "{bad}");
        }
        let Args::Open { device, orientation, .. } = parse_args(&json!({"action": "open", "path": "a.html", "device": "Phone"})).unwrap() else { panic!() };
        assert_eq!((device, orientation), (Some("phone"), None));
        let Args::Open { device, orientation, .. } = parse_args(&json!({"action": "open", "path": "a.html", "device": "tablet", "orientation": "Landscape"})).unwrap() else {
            panic!()
        };
        assert_eq!((device, orientation), (Some("tablet"), Some("landscape")));
        assert!(matches!(parse_args(&json!({"action": "logs", "limit": "9999"})).unwrap(), Args::Logs { limit: MAX_LIMIT, .. }));
        let Args::Page { command, timeout, .. } = parse_args(&json!({"action": "wait", "text": "Saved", "timeout_ms": 60_000})).unwrap() else { panic!() };
        assert_eq!(command, json!({"action": "wait", "text": "Saved", "timeout_ms": MAX_WAIT_MS}));
        assert_eq!(timeout, Duration::from_millis(MAX_WAIT_MS) + Duration::from_secs(5));
        let Args::Page { command, .. } = parse_args(&json!({"action": "fill", "ref": "e2", "value": ""})).unwrap() else { panic!() };
        assert_eq!(command, json!({"action": "fill", "ref": "e2", "value": ""}));
        let Args::Page { command, target: Some(Target::Url(_)), .. } = parse_args(&json!({"action": "snapshot", "url": "http://localhost:5173"})).unwrap() else { panic!() };
        assert_eq!(command, json!({"action": "snapshot"}));
    }

    #[test]
    fn navigate_reads_url_or_path_as_the_destination_when_to_is_missing() {
        for (given, to) in [
            (json!({"url": "http://localhost:8741/snap.html"}), "/snap.html"),
            (json!({"url": "http://127.0.0.1:8799/"}), "/"),
            (json!({"url": "http://127.0.0.1:8799"}), "/"),
            (json!({"url": "http://localhost:1/a?x=1#top"}), "/a?x=1#top"),
            (json!({"url": "http://localhost:1?x=1"}), "/?x=1"),
            (json!({"path": "/snap.html"}), "/snap.html"),
            (json!({"path": "snap.html"}), "/snap.html"),
            (json!({"url": "http://localhost:8799/", "device": "phone"}), "/"),
        ] {
            let mut a = json!({"action": "navigate"});
            a.as_object_mut().unwrap().extend(given.as_object().unwrap().clone());
            let Args::Page { command, target, .. } = parse_args(&a).unwrap() else { panic!("{a}") };
            assert_eq!(command, json!({"action": "navigate", "to": to}), "{a}");
            assert!(target.is_some(), "the page is still picked by the same field: {a}");
        }
        // `to` wins over url/path.
        let Args::Page { command, .. } = parse_args(&json!({"action": "navigate", "to": "reload", "url": "http://localhost:1/x"})).unwrap() else { panic!() };
        assert_eq!(command, json!({"action": "navigate", "to": "reload"}));
        // With no destination at all the error says what to send.
        let err = parse_args(&json!({"action": "navigate", "key": "reload"})).err().unwrap();
        assert!(err[0].contains("action 'open'"), "{err:?}");
    }
}
