//! Windows toast knowledge: a toast that can be withdrawn.
//!
//! Windows posts its toast through WinRT directly: notify-rust hands back no
//! handle on a shown toast, so the toast carries a tag derived from its
//! session, and reading the session withdraws that tag from the notification
//! history. The pure parts (tag, XML, the dismissal decision) live here so
//! their tests run on every platform; only the posting and withdrawal below
//! are Windows-only.

/// Why a toast went away, as the wait decision sees it: the reasons the
/// WinRT dismissal reports, plus [`Dismissal::Unknown`] when it would not
/// say.
#[derive(Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)] // used on Windows, and by the tests everywhere
enum Dismissal {
    UserCanceled,
    ApplicationHidden,
    TimedOut,
    Unknown,
}

/// Whether a dismissal ends the wait for the toast's click. A toast that
/// timed out moved to the notification list, still to be read: reading its
/// session must still withdraw it, so the wait lives on. Every other
/// dismissal ends the wait, and so does a reason that could not be read.
#[allow(dead_code)] // used on Windows, and by the tests everywhere
fn dismissal_ends_wait(dismissal: Dismissal) -> bool {
    !matches!(dismissal, Dismissal::TimedOut)
}

/// The longest a Windows toast tag may be: the toast API's own limit.
#[allow(dead_code)] // called only on Windows, and by the tests everywhere
const TOAST_TAG_MAX_CHARS: usize = 64;

/// The tag a session's toast is posted with: its server, then its session.
/// One session id can appear on two servers, so the tag names both; the
/// same pair always derives the same tag, because posting and withdrawing
/// must agree on it.
#[allow(dead_code)] // called only on Windows, and by the tests everywhere
pub fn toast_tag(server_key: &str, session: &str) -> String {
    let sanitize = |text: &str| {
        text.chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect::<String>()
    };
    let tag = format!("{}-{}", sanitize(server_key), sanitize(session));
    if tag.len() <= TOAST_TAG_MAX_CHARS {
        return tag;
    }
    // Past the limit: a prefix of the tag plus a hash of all of it, so two
    // long keys sharing a prefix stay apart.
    format!("{}-{:08x}", &tag[..TOAST_TAG_MAX_CHARS - 9], fnv1a(tag.as_bytes()))
}

/// FNV-1a, for the tag's hash suffix: no dependency, and stable within a
/// run, which is all the tag needs.
#[allow(dead_code)] // called only on Windows, and by the tests everywhere
fn fnv1a(bytes: &[u8]) -> u32 {
    let mut hash = 0x811c_9dc5u32;
    for &byte in bytes {
        hash = (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193);
    }
    hash
}

/// Escape the five XML entities, so a title or a button can never end the
/// text it sits in or start markup of its own.
#[allow(dead_code)] // called only on Windows, and by the tests everywhere
fn escape_toast_text(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// The toast XML: title, then body, then — as a direct child of `<toast>`,
/// after the visual, where the toast schema has them — the buttons. Shown
/// for a short time and silent, as the notify-rust toast was.
#[allow(dead_code)] // called only on Windows, and by the tests everywhere
fn toast_xml(title: &str, body: &str, actions: &[(String, String)]) -> String {
    let mut xml = String::from("<toast duration=\"short\"><visual><binding template=\"ToastGeneric\">");
    xml.push_str(&format!(
        "<text>{}</text><text>{}</text>",
        escape_toast_text(title),
        escape_toast_text(body)
    ));
    xml.push_str("</binding></visual><audio silent=\"true\"/>");
    if !actions.is_empty() {
        xml.push_str("<actions>");
        for (id, label) in actions {
            xml.push_str(&format!(
                "<action content=\"{}\" arguments=\"{}\"/>",
                escape_toast_text(label),
                escape_toast_text(id)
            ));
        }
        xml.push_str("</actions>");
    }
    xml.push_str("</toast>");
    xml
}

#[cfg(target_os = "windows")]
use windows::core::{HSTRING, Interface};
#[cfg(target_os = "windows")]
use windows::Data::Xml::Dom::XmlDocument;
#[cfg(target_os = "windows")]
use windows::Foundation::TypedEventHandler;
#[cfg(target_os = "windows")]
use windows::UI::Notifications::{
    ToastActivatedEventArgs, ToastDismissalReason, ToastDismissedEventArgs, ToastNotification, ToastNotificationManager,
};

/// The AUMID the toasts are posted under: the one notify-rust fell back
/// to when it had no application id of its own, kept so toasts look and
/// behave exactly as before and [`remove`] finds them.
#[cfg(target_os = "windows")]
const APP_ID: &str = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

/// The group every session toast is posted in; [`remove`] names it with
/// the tag.
#[cfg(target_os = "windows")]
const GROUP: &str = "openagentd";

/// A shown toast: the channel its handlers report clicks and dismissal
/// on.
#[cfg(target_os = "windows")]
pub struct Shown {
    pub events: std::sync::mpsc::Receiver<String>,
}

/// What takes a Windows toast down: its tag, which the notification
/// history finds it by, and the wait's channel, so withdrawing it ends
/// the thread parked on its click.
#[cfg(target_os = "windows")]
pub struct Takedown {
    pub tag: String,
    pub closer: std::sync::mpsc::Sender<String>,
}

/// Post the toast, with its tag and group when it belongs to a session.
/// A button click arrives as the button's arguments and a click on the
/// toast itself as the empty launch string: the handler routes them the
/// way notify-rust did (the button's id, or `default`).
#[cfg(target_os = "windows")]
pub fn show(summary: &str, body: &str, actions: &[(String, String)], tag: Option<&str>) -> windows::core::Result<(Shown, Takedown)> {
    let (sender, events) = std::sync::mpsc::channel();

    let document = XmlDocument::new()?;
    document.LoadXml(&HSTRING::from(toast_xml(summary, body, actions)))?;
    let toast = ToastNotification::CreateToastNotification(&document)?;
    if let Some(tag) = tag {
        toast.SetTag(&HSTRING::from(tag))?;
        toast.SetGroup(&HSTRING::from(GROUP))?;
    }

    let activated_sender = sender.clone();
    let activated = TypedEventHandler::<ToastNotification, windows::core::IInspectable>::new(move |_, args| {
        let action = match args.as_ref() {
            Some(insp) => insp
                .cast::<ToastActivatedEventArgs>()
                .ok()
                .and_then(|args| args.Arguments().ok())
                .filter(|arguments| !arguments.is_empty())
                .map_or_else(|| "default".to_string(), |arguments| arguments.to_string()),
            None => "default".to_string(),
        };
        let _ = activated_sender.send(action);
        Ok(())
    });
    toast.Activated(&activated)?;

    // A toast that timed out moved to the notification list, still to be
    // read: its wait lives on, and reading the session withdraws it.
    // Every other dismissal ends the wait, and so does a reason the
    // system would not tell us.
    let dismissed_sender = sender.clone();
    let dismissed = TypedEventHandler::<ToastNotification, ToastDismissedEventArgs>::new(move |_, args| {
        let dismissal = args.as_ref().map_or(Dismissal::Unknown, |args| match args.Reason() {
            Ok(reason) if reason == ToastDismissalReason::TimedOut => Dismissal::TimedOut,
            Ok(reason) if reason == ToastDismissalReason::UserCanceled => Dismissal::UserCanceled,
            Ok(reason) if reason == ToastDismissalReason::ApplicationHidden => Dismissal::ApplicationHidden,
            Ok(_) | Err(_) => Dismissal::Unknown,
        });
        if dismissal_ends_wait(dismissal) {
            let _ = dismissed_sender.send("__closed".to_string());
        }
        Ok(())
    });
    toast.Dismissed(&dismissed)?;

    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(APP_ID))?.Show(&toast)?;
    Ok((
        Shown { events },
        Takedown {
            tag: tag.unwrap_or_default().to_string(),
            closer: sender,
        },
    ))
}

/// Take the session's toast off the screen and out of the notification
/// list: the tag and group it was posted with, under the AUMID it was
/// posted under. Every other toast stays.
#[cfg(target_os = "windows")]
pub fn remove(tag: &str) {
    if tag.is_empty() {
        return;
    }
    let result = ToastNotificationManager::History().and_then(|history| {
        history.RemoveGroupedTagWithId(&HSTRING::from(tag), &HSTRING::from(GROUP), &HSTRING::from(APP_ID))
    });
    if let Err(error) = result {
        log::warn!("desktop_notification_withdraw_failed error={error:?}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── Windows toast tag and XML ──────────────────────────────────────
    //
    // The tag is what withdraws a session's toast on Windows, and the XML
    // is what it is posted as; both are pure, so they are checked here
    // even though only Windows posts them.

    #[test]
    fn two_sessions_get_different_tags_and_one_tag_names_server_and_session() {
        let first = crate::island::id_key("11111111-2222-3333-4444-555555555555");
        let second = crate::island::id_key("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
        let tag = toast_tag("bundled", &first);
        assert_eq!(tag, toast_tag("bundled", &first), "posting and withdrawing must agree");
        assert_ne!(tag, toast_tag("bundled", &second), "two sessions stay apart");
        // One session id can appear on two servers: the tag names both.
        assert_ne!(tag, toast_tag("https://other.example:8443", &first));
    }

    #[test]
    fn a_tag_never_exceeds_the_toast_api_limit() {
        let long_server = format!("https://{}", "x".repeat(200));
        let tag = toast_tag(&long_server, &"y".repeat(200));
        assert!(tag.chars().count() <= TOAST_TAG_MAX_CHARS);
        assert_eq!(tag.chars().count(), TOAST_TAG_MAX_CHARS, "the cut fills the limit");
        // Two long keys sharing a prefix stay apart: the hash suffix.
        assert_ne!(toast_tag(&long_server, "a"), toast_tag(&long_server, "b"));
    }

    #[test]
    fn a_hostile_title_stays_text_in_the_toast_xml() {
        let xml = toast_xml("<script> & \"q\"", "body", &[("answer:0".to_string(), "<b>".to_string())]);
        assert!(!xml.contains("<script>"), "the title must not become markup");
        assert!(xml.contains("<text>&lt;script&gt; &amp; &quot;q&quot;</text>"));
        // A button carries its label as content and its id as arguments.
        assert!(xml.contains("<action content=\"&lt;b&gt;\" arguments=\"answer:0\"/>"));
    }

    #[test]
    fn the_toast_xml_is_the_whole_toast_with_its_buttons() {
        assert_eq!(
            toast_xml("Done · web", "The turn finished", &[]),
            "<toast duration=\"short\"><visual><binding template=\"ToastGeneric\">\
             <text>Done · web</text><text>The turn finished</text>\
             </binding></visual><audio silent=\"true\"/></toast>"
        );
        assert_eq!(
            toast_xml(
                "Needs you",
                "Answer?",
                &[("answer:0".to_string(), "Wait".to_string()), ("default".to_string(), "Open to answer".to_string())]
            ),
            "<toast duration=\"short\"><visual><binding template=\"ToastGeneric\">\
             <text>Needs you</text><text>Answer?</text>\
             </binding></visual><audio silent=\"true\"/>\
             <actions><action content=\"Wait\" arguments=\"answer:0\"/>\
             <action content=\"Open to answer\" arguments=\"default\"/></actions></toast>"
        );
    }

    #[test]
    fn a_toast_that_timed_out_keeps_its_wait_and_every_other_dismissal_ends_it() {
        assert!(!dismissal_ends_wait(Dismissal::TimedOut), "it moved to the list, still unread");
        assert!(dismissal_ends_wait(Dismissal::UserCanceled));
        assert!(dismissal_ends_wait(Dismissal::ApplicationHidden));
        assert!(dismissal_ends_wait(Dismissal::Unknown), "a reason that could not be read counts as closed");
    }
}
