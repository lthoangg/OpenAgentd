//! Tests of `pet.rs`: kept beside it so the module stays readable.

use super::geometry::*;
use super::menu::*;
use super::bubbles::*;
use super::commands::*;
use super::settings::*;
use super::*;
use crate::island::IslandSession;

fn on() -> PetSettings {
    PetSettings { enabled: true, ..PetSettings::default() }
}

#[test]
fn the_pet_is_off_by_default_with_bubbles_ready_once_it_is_turned_on() {
    let defaults = PetSettings::default();
    assert!(!defaults.enabled);
    assert!(defaults.bubbles);
    assert_eq!(defaults.bubble_kinds, BubbleKinds { input_needed: true, assistant_done: true });
    assert!(!defaults.show_when_frontmost);
    assert_eq!(defaults.position, None);
}

#[test]
fn it_shows_only_when_on_and_steps_aside_for_the_app_and_full_screen_apps() {
    assert!(!should_show(&PetSettings::default(), false, false));
    assert!(should_show(&on(), false, false));
    assert!(!should_show(&on(), true, false), "OpenAgentd in front");
    assert!(should_show(&PetSettings { show_when_frontmost: true, ..on() }, true, false));
    assert!(!should_show(&on(), false, true), "full-screen app in front");
}

#[test]
fn settings_saved_with_the_old_full_screen_switch_still_load() {
    let old: PetSettings = serde_json::from_str(r#"{"enabled": true, "hideInFullscreen": false, "colour": "blue"}"#).unwrap();
    assert_eq!(old, PetSettings { enabled: true, colour: PetColour::Blue, ..PetSettings::default() });
}

// The Reminders switch controlled nothing: no server sends a
// `reminder_fired` notification.
#[test]
fn the_pet_has_no_reminder_bubbles_and_still_reads_settings_saved_with_them() {
    let saved: PetSettings =
        serde_json::from_str(r#"{"enabled": true, "bubbleKinds": {"inputNeeded": true, "assistantDone": false, "reminderFired": false}}"#).unwrap();
    assert!(saved.bubble_kinds.input_needed && !saved.bubble_kinds.assistant_done);
    let written = serde_json::to_value(&saved).unwrap();
    assert_eq!(written["bubbleKinds"], serde_json::json!({"inputNeeded": true, "assistantDone": false}), "the key is no longer written");
    assert!(!claims(&on(), true, "reminder_fired"), "a kind nothing sends keeps the banner");
}

#[test]
fn it_takes_a_notification_only_while_on_screen_with_bubbles_for_that_kind() {
    for kind in ["input_needed", "assistant_done"] {
        assert!(claims(&on(), true, kind), "{kind}");
        assert!(!claims(&on(), false, kind), "{kind}: hidden pets fall back to the banner");
        assert!(!claims(&PetSettings::default(), true, kind), "{kind}: pet off");
        assert!(!claims(&PetSettings { bubbles: false, ..on() }, true, kind), "{kind}: bubbles off");
    }
    let no_done = PetSettings { bubble_kinds: BubbleKinds { assistant_done: false, ..BubbleKinds::default() }, ..on() };
    assert!(!claims(&no_done, true, "assistant_done"));
    assert!(claims(&no_done, true, "input_needed"));
    assert!(!claims(&on(), true, "something_new"), "unknown kinds keep the banner");
}

#[test]
fn bubble_tones_follow_the_kind_and_for_an_older_server_a_failed_title() {
    assert_eq!(bubble_tone("input_needed", None, "Needs input · web"), "input");
    // A server before v3.55.0 sends no outcome: the title's first words say it.
    assert_eq!(bubble_tone("assistant_done", None, "Failed · web"), "failed");
    assert_eq!(bubble_tone("assistant_done", None, "Done · web"), "done");
    assert_eq!(bubble_tone("assistant_done", None, "Goal achieved · web"), "done");
    assert_eq!(bubble_tone("assistant_done", None, "Goal blocked · web"), "failed");
}

#[test]
fn a_notification_event_becomes_a_bubble() {
    let data = r#"{"type":"desktop_notification","notification_id":"n1","kind":"assistant_done","session_id":"s1","title":"Failed · web","body":"Fix login"}"#;
    assert_eq!(
        bubble_from_event(data),
        Some(PetBubble {
            id: "n1".into(),
            kind: "assistant_done".into(),
            tone: "failed",
            session_id: Some("s1".into()),
            title: "Failed · web".into(),
            body: "Fix login".into(),
            question_id: None,
        })
    );
    assert_eq!(bubble_from_event(r#"{"kind":"assistant_done","title":"x"}"#), None, "no id");
    assert_eq!(bubble_from_event("not json"), None);
}

// The server says how the turn ended; the title's words are for people.
#[test]
fn a_bubble_s_tone_is_the_outcome_the_server_sent_not_the_title_s_first_word() {
    let tone = |title: &str, outcome: &str| {
        let data = serde_json::json!({"notification_id": "n", "kind": "assistant_done", "title": title, "body": "", "outcome": outcome});
        bubble_from_event(&data.to_string()).unwrap().tone
    };
    assert_eq!(tone("Could not finish · web", "failed"), "failed");
    assert_eq!(tone("Failed to launch · web", "done"), "done", "a workspace or wording that starts with Failed");
    // A goal that cannot go on droops like a failure; one that ended or paused does not.
    assert_eq!(tone("Goal blocked · web", "goal_blocked"), "failed");
    assert_eq!(tone("Goal achieved · web", "goal_achieved"), "done");
    assert_eq!(tone("Goal paused · web", "goal_paused"), "done");
}

#[test]
fn a_window_request_becomes_the_same_bubble_as_the_event() {
    let event = r#"{"notification_id":"n1","kind":"input_needed","session_id":"s1","title":"Needs input · api","body":"Keep v1?"}"#;
    let request = bubble_from_request("input_needed", Some("n1"), Some("s1"), "Needs input · api", "Keep v1?", None);
    assert_eq!(Some(request), bubble_from_event(event), "same id, so it shows once");
    let no_id = bubble_from_request("assistant_done", None, None, "Done", "x", None);
    assert_eq!(no_id.id, bubble_from_request("assistant_done", None, None, "Done", "x", None).id);
    // The window passes on how the turn ended, so both bubbles look alike.
    let blocked = bubble_from_request("assistant_done", Some("n2"), Some("s1"), "Goal blocked · api", "x", Some("goal_blocked"));
    assert_eq!(blocked.tone, "failed");
}

#[test]
fn a_question_is_titled_in_the_one_vocabulary_whatever_the_backend_calls_it() {
    assert_eq!(display_title("input_needed", "Needs input · api"), "Needs you · api");
    assert_eq!(display_title("input_needed", "Needs input"), "Needs you");
    assert_eq!(display_title("input_needed", "Needs you · api"), "Needs you · api");
    assert_eq!(display_title("assistant_done", "Needs input · api"), "Needs input · api", "only a question's title is renamed");
    let event = r#"{"notification_id":"n1","kind":"input_needed","session_id":"s1","title":"Needs input · api","body":"Keep v1?"}"#;
    assert_eq!(bubble_from_event(event).unwrap().title, "Needs you · api");
    assert_eq!(bubble_from_request("input_needed", Some("n1"), Some("s1"), "Needs input · api", "Keep v1?", None).title, "Needs you · api");
}

#[test]
fn each_notification_is_taken_once() {
    let mut seen = VecDeque::new();
    assert!(remember(&mut seen, "a", 2));
    assert!(!remember(&mut seen, "a", 2));
    assert!(remember(&mut seen, "b", 2));
    assert!(remember(&mut seen, "c", 2));
    assert!(remember(&mut seen, "a", 2), "the oldest id was dropped at the cap");
}

#[test]
fn the_pose_counts_running_and_waiting_sessions() {
    let session = |id: &str, state| IslandSession {
        id: id.into(),
        title: id.into(),
        workspace: None,
        state,
        question: None,
        question_id: None,
        server: None,
        server_id: None,
        goal: None,
        sent_from: None,
        finished_seq: None,
    };
    let status = IslandStatus {
        seq: 1,
        sessions: vec![session("a", SessionState::NeedsInput), session("b", SessionState::Running), session("c", SessionState::Running)],
        unread: vec![session("d", SessionState::Done)],
        unreachable: Vec::new(),
        held: Vec::new(),
        more_unread: 0,
    };
    let pet = pet_status(&status);
    assert_eq!((pet.running, pet.needs_input), (2, 1));
}

// A question that came while the pet was hidden (or before its page
// loaded) left the `!` pose with no bubble; one answered in the app
// stayed up while another still waited.
#[test]
fn the_status_lists_each_waiting_question_and_the_sessions_held_by_an_outage() {
    let mut asked = IslandSession {
        id: "AB-cd".into(),
        title: "Orders".into(),
        workspace: Some("api".into()),
        state: SessionState::NeedsInput,
        question: Some("Keep v1?".into()),
        question_id: Some("q1".into()),
        server: None,
        server_id: Some(ServerId::Bundled),
        goal: None,
        sent_from: None,
        finished_seq: None,
    };
    let status = IslandStatus { sessions: vec![asked.clone()], held: vec!["zz".into()], ..IslandStatus::default() };
    let pet = pet_status(&status);
    assert_eq!(
        pet.waiting,
        [WaitingQuestion {
            id: "waiting:abcd:q1".into(),
            session_id: "AB-cd".into(),
            session_key: "abcd".into(),
            title: "Needs you · api".into(),
            body: "Keep v1?".into(),
            question_id: Some("q1".into()),
        }]
    );
    assert_eq!(pet.held, ["zz"]);
    assert_eq!(waiting_route(&pet.waiting[0].id), Some("abcd"));
    assert_eq!(waiting_route("n-123"), None);

    // Before the server's copy of the question arrives, the title stands in.
    (asked.question, asked.question_id, asked.workspace) = (None, None, None);
    let pet = pet_status(&IslandStatus { sessions: vec![asked], ..IslandStatus::default() });
    assert_eq!((pet.waiting[0].id.as_str(), pet.waiting[0].title.as_str(), pet.waiting[0].body.as_str()), ("waiting:abcd:", "Needs you", "Orders"));
    let wire = serde_json::to_value(&pet).unwrap();
    assert_eq!(wire["waiting"][0]["sessionKey"], "abcd");
}

// After 50 later notifications a question still shown opened nothing.
#[test]
fn a_full_route_list_lets_finished_turns_go_before_questions() {
    let route = |id: &str, kind: &str| Route { notification_id: id.into(), session_id: id.into(), server: ServerId::Bundled, kind: kind.into() };
    let mut routes: VecDeque<Route> = VecDeque::new();
    routes.push_back(route("q", "input_needed"));
    for i in 1..MAX_ROUTES {
        routes.push_back(route(&format!("d{i}"), "assistant_done"));
    }
    evict_route(&mut routes);
    assert_eq!(routes.len(), MAX_ROUTES - 1);
    assert_eq!(routes[0].notification_id, "q", "the question keeps its route");
    assert_eq!(routes[1].notification_id, "d2");

    let mut questions: VecDeque<Route> = (0..MAX_ROUTES).map(|i| route(&format!("q{i}"), "input_needed")).collect();
    evict_route(&mut questions);
    assert_eq!(questions[0].notification_id, "q1", "only questions: the oldest goes");
}

#[test]
fn the_window_covers_the_work_area() {
    let work = Area { x: 0, y: 25, width: 1440, height: 800, scale: 2.0 };
    assert_eq!(pet_frame(work), work);
    let bad_scale = pet_frame(Area { scale: f64::NAN, ..work });
    assert_eq!(bad_scale.scale, 1.0);
}

#[test]
fn the_pointer_is_read_in_the_strips_css_pixels() {
    let strip = Area { x: 100, y: 500, width: 2000, height: 520, scale: 2.0 };
    assert_eq!(local_point(&strip, 300.0, 700.0), (100.0, 100.0));
}

fn work() -> Area {
    // A 2x display whose work area starts below a menu bar: 1440 x 800 CSS px.
    Area { x: 0, y: 50, width: 2880, height: 1600, scale: 2.0 }
}

#[test]
fn the_window_is_a_full_width_lane_of_the_height_asked_for() {
    let ask = HitRect { x: 0.0, y: 700.0, width: 1440.0, height: 100.0 };
    let frame = window_frame(Some(&ask), &work(), false);
    // Physical pixels on screen: the work area's top (50) plus 700 CSS px at 2x.
    assert_eq!(frame, Area { x: 0, y: 50 + 1400, width: 2880, height: 200, scale: 2.0 });
    assert!(u64::from(frame.width) * u64::from(frame.height) < u64::from(work().width) * u64::from(work().height) / 4);
}

#[test]
fn the_window_never_leaves_the_work_area() {
    let w = work();
    // Reaching past every edge is cut to the edges.
    let past = HitRect { x: -50.0, y: -30.0, width: 5000.0, height: 5000.0 };
    assert_eq!(window_frame(Some(&past), &w, false), w);
    let below = HitRect { x: 100.0, y: 760.0, width: 300.0, height: 200.0 };
    let frame = window_frame(Some(&below), &w, false);
    assert_eq!((frame.y + frame.height as i32), w.y + w.height as i32, "ends at the bottom edge");
    assert_eq!(frame.x, 200);
    // Nowhere near it: a window of at least the least size, inside.
    let off = HitRect { x: 9000.0, y: 9000.0, width: 10.0, height: 10.0 };
    let frame = window_frame(Some(&off), &w, false);
    assert!(frame.width >= MIN_FRAME && frame.height >= MIN_FRAME);
    assert!(frame.x + frame.width as i32 <= w.width as i32);
    assert!(frame.y + frame.height as i32 <= w.y + w.height as i32);
}

#[test]
fn a_drag_gives_the_window_the_whole_work_area_and_a_drop_takes_it_back() {
    let ask = HitRect { x: 0.0, y: 700.0, width: 1440.0, height: 100.0 };
    assert_eq!(window_frame(Some(&ask), &work(), true), work());
    assert_ne!(window_frame(Some(&ask), &work(), false), work());
}

#[test]
fn the_window_is_the_whole_work_area_without_a_usable_request() {
    assert_eq!(window_frame(None, &work(), false), work());
    let bad = HitRect { x: f64::NAN, y: 0.0, width: 10.0, height: 10.0 };
    assert_eq!(window_frame(Some(&bad), &work(), false), work());
    let odd_scale = Area { scale: f64::NAN, ..work() };
    assert_eq!(window_frame(None, &odd_scale, false).scale, 1.0);
}

#[test]
fn the_frame_is_rounded_to_whole_physical_pixels() {
    let w = Area { x: 0, y: 0, width: 1500, height: 1000, scale: 1.25 };
    let ask = HitRect { x: 0.0, y: 100.3, width: 1200.0, height: 50.2 };
    let f = window_frame(Some(&ask), &w, false);
    assert_eq!((f.y, f.height), (125, 63));
    assert_eq!((f.x, f.width), (0, 1500));
}

#[test]
fn the_page_is_told_its_frame_in_css_pixels_inside_the_work_area() {
    let w = work();
    let ask = HitRect { x: 0.0, y: 700.0, width: 1440.0, height: 100.0 };
    let frame = window_frame(Some(&ask), &w, false);
    assert_eq!(page_frame(&frame, &w), PageFrame { x: 0.0, y: 700.0, width: 1440.0, height: 100.0 });
    assert_eq!(page_size(&w), PageSize { width: 1440.0, height: 800.0 });
    assert_eq!(page_frame(&w, &w), PageFrame { x: 0.0, y: 0.0, width: 1440.0, height: 800.0 });
}

// Hit areas, the pointer and the ledges stay in the work area's pixels
// whatever the window's frame is: a point read in the window's own pixels
// and moved by the window's offset is the same point.
#[test]
fn the_pointer_means_the_same_point_in_the_window_and_in_the_work_area() {
    let w = work();
    let ask = HitRect { x: 0.0, y: 700.0, width: 1440.0, height: 100.0 };
    let window = window_frame(Some(&ask), &w, false);
    let frame = page_frame(&window, &w);
    for (x, y) in [(300.0, 1500.0), (2000.0, 1600.0), (5.0, 1450.0)] {
        let (ax, ay) = local_point(&w, x, y);
        let (wx, wy) = local_point(&window, x, y);
        assert_eq!((wx + frame.x, wy + frame.y), (ax, ay), "at {x},{y}");
    }
}

#[test]
fn other_windows_are_placed_in_the_work_area_not_in_the_window() {
    let w = work();
    let screen = ScreenWindow { id: 5, x: 400.0, y: 650.0, width: 800.0, height: 400.0 };
    let in_area = page_windows(&[screen], &w);
    assert_eq!(in_area, [PageWindow { id: 5, x: 200.0, y: 300.0, width: 400.0, height: 200.0 }]);
    // A window above the lane is still a ledge: the lane does not hide it.
    assert_eq!(in_area[0].y, 300.0);
}

#[test]
fn the_window_starts_as_a_lane_around_where_the_pet_was_dropped() {
    let w = work();
    // Default: standing on the bottom edge, medium size.
    let ask = initial_request(None, PetSize::Medium, &w);
    assert_eq!(ask, HitRect { x: 0.0, y: 800.0 - 12.0 - 48.0 - 56.0 + 12.0, width: 1440.0, height: 48.0 + 56.0 });
    let frame = window_frame(Some(&ask), &w, false);
    assert_eq!(frame.y + frame.height as i32, w.y + w.height as i32, "reaches the bottom");
    // Dropped higher up, large: the lane follows, and is taller.
    let high = PetPosition { display: String::new(), x: 0.5, y: 0.5, at: None };
    let ask = initial_request(Some(&high), PetSize::Large, &w);
    assert_eq!(ask.y, (400.0_f64 - 48.0 * 1.4 - 56.0).round());
    assert_eq!(ask.y + ask.height, 412.0);
    // Near the top it stops at the top.
    let top = PetPosition { display: String::new(), x: 0.5, y: 0.0, at: None };
    let ask = initial_request(Some(&top), PetSize::Medium, &w);
    assert_eq!(ask.y, 0.0);
    assert!(ask.height >= 12.0);
    assert_eq!(size_scale(PetSize::Small), 0.75);
}

#[test]
fn clicks_go_through_except_over_the_pet_and_its_bubbles_or_while_dragging() {
    let hits = [HitRect { x: 100.0, y: 200.0, width: 64.0, height: 48.0 }, HitRect { x: 90.0, y: 40.0, width: 290.0, height: 140.0 }];
    assert!(takes_clicks(&hits, false, Some((120.0, 220.0))), "on the pet");
    assert!(takes_clicks(&hits, false, Some((300.0, 100.0))), "on a bubble");
    assert!(!takes_clicks(&hits, false, Some((600.0, 220.0))), "beside the pet");
    assert!(!takes_clicks(&hits, false, None), "pointer unknown");
    assert!(takes_clicks(&hits, true, Some((600.0, 220.0))), "dragging");
    assert!(!HitRect { x: f64::NAN, y: 0.0, width: 1.0, height: 1.0 }.is_valid());
}

#[test]
fn the_pointer_is_polled_often_only_near_the_pet_or_while_dragging() {
    let hits = [HitRect { x: 1000.0, y: 300.0, width: 64.0, height: 48.0 }];
    assert!(near_hits(&hits, false, Some((1100.0, 200.0))), "just above and beside it");
    assert!(!near_hits(&hits, false, Some((100.0, 320.0))), "far to the left");
    assert!(!near_hits(&hits, false, Some((1020.0, 900.0))), "far below");
    assert!(!near_hits(&[], false, Some((0.0, 0.0))), "nothing to click");
    assert!(near_hits(&hits, true, None), "dragging");
}

#[test]
fn the_page_hears_of_the_pointer_only_near_the_pet_itself() {
    let pet = HitRect { x: 1000.0, y: 300.0, width: 64.0, height: 48.0 };
    let bubble = HitRect { x: 100.0, y: 40.0, width: 290.0, height: 140.0 };
    assert_eq!(pointer_near_pet(&[pet, bubble], Some((1100.0, 250.0))), Some((1100.0, 250.0)));
    assert_eq!(pointer_near_pet(&[pet, bubble], Some((150.0, 60.0))), None, "near the bubble only");
    assert_eq!(pointer_near_pet(&[pet], Some((1020.0, 900.0))), None, "far below");
    assert_eq!(pointer_near_pet(&[], Some((0.0, 0.0))), None, "no pet drawn");
    assert_eq!(pointer_near_pet(&[pet], None), None, "pointer unknown");
}

#[test]
fn other_windows_reach_the_page_in_its_css_pixels_front_first() {
    let strip = Area { x: 0, y: 50, width: 2000, height: 1000, scale: 2.0 };
    let front = ScreenWindow { id: 7, x: 200.0, y: 450.0, width: 800.0, height: 400.0 };
    let behind = ScreenWindow { id: 3, x: 1000.0, y: 250.0, width: 900.0, height: 700.0 };
    assert_eq!(
        page_windows(&[front, behind], &strip),
        [PageWindow { id: 7, x: 100.0, y: 200.0, width: 400.0, height: 200.0 }, PageWindow { id: 3, x: 500.0, y: 100.0, width: 450.0, height: 350.0 }],
    );
}

#[test]
fn tiny_and_off_screen_windows_are_left_out() {
    let strip = Area { x: 0, y: 0, width: 1000, height: 800, scale: 1.0 };
    let tiny = ScreenWindow { id: 1, x: 10.0, y: 10.0, width: 40.0, height: 20.0 };
    let elsewhere = ScreenWindow { id: 2, x: 3000.0, y: 100.0, width: 600.0, height: 400.0 };
    let partly = ScreenWindow { id: 3, x: 800.0, y: 100.0, width: 600.0, height: 400.0 };
    let broken = ScreenWindow { id: 4, x: f64::NAN, y: 0.0, width: 600.0, height: 400.0 };
    let ids: Vec<u64> = page_windows(&[tiny, elsewhere, partly, broken], &strip).iter().map(|w| w.id).collect();
    assert_eq!(ids, [3]);
}

#[test]
fn it_climbs_on_windows_by_default_but_only_when_playful_or_chaotic() {
    assert!(PetSettings::default().climb);
    let climber = |movement| PetSettings { movement, ..on() };
    assert!(climbs(&climber(PetMovement::Playful)));
    assert!(climbs(&climber(PetMovement::Chaotic)));
    assert!(!climbs(&climber(PetMovement::Calm)));
    assert!(!climbs(&climber(PetMovement::Still)));
    assert!(!climbs(&PetSettings { climb: false, ..climber(PetMovement::Chaotic) }));
    let old: PetSettings = serde_json::from_str(r#"{"enabled": true}"#).unwrap();
    assert!(old.climb, "settings saved before it could climb");
}

#[test]
fn settings_saved_with_the_old_ladders_switch_still_load() {
    // A file written while ladders existed has a `toys` key: it is ignored, the rest is kept.
    let old: PetSettings = serde_json::from_str(r#"{"enabled":true,"toys":false,"climb":false}"#).unwrap();
    assert!(old.enabled);
    assert!(!old.climb, "the other options are kept");
    let old: PetSettings = serde_json::from_str(r#"{"enabled":true,"toys":true,"movement":"playful"}"#).unwrap();
    assert!(old.climb, "absent: the default");
    assert_eq!(old.movement, PetMovement::Playful);
    // It is not written back.
    assert!(!serde_json::to_string(&old).unwrap().contains("toys"));
    // A patch from the old Settings page that still sends it is accepted and leaves the rest alone.
    let patch: PetSettingsPatch = serde_json::from_str(r#"{"toys": false, "colour": "blue"}"#).unwrap();
    let patched = old.with(patch);
    assert_eq!(patched.colour, PetColour::Blue);
    assert_eq!(patched.movement, PetMovement::Playful);
}

#[test]
fn the_saved_display_is_used_when_it_is_still_there() {
    let display = |name: &str| DisplayInfo { name: name.into(), work: Area { x: 0, y: 0, width: 10, height: 10, scale: 1.0 }, bottom: 10 };
    let list = [display("Built-in"), display("LG")];
    let saved = |name: &str| PetPosition { display: name.into(), x: 0.5, y: 1.0, at: None };
    assert_eq!(pick_display(&list, Some(&saved("LG"))).unwrap().name, "LG");
    assert_eq!(pick_display(&list, Some(&saved("Unplugged"))).unwrap().name, "Built-in");
    assert_eq!(pick_display(&list, None).unwrap().name, "Built-in");
    assert!(pick_display(&[], None).is_none());
}

// Two monitors of the same model have the same name: a drop on the second
// was saved as the first, and the pet snapped back.
#[test]
fn two_displays_with_one_name_are_told_apart_by_where_they_are() {
    let display = |x: i32| DisplayInfo { name: "DELL U2723QE".into(), work: Area { x, y: 0, width: 3840, height: 2100, scale: 2.0 }, bottom: 2160 };
    let list = [display(0), display(3840)];
    let on = |at: Option<(i32, i32)>| PetPosition { display: "DELL U2723QE".into(), x: 0.5, y: 1.0, at };
    assert_eq!(pick_display(&list, Some(&on(Some((3840, 0))))).unwrap().work.x, 3840);
    assert_eq!(pick_display(&list, Some(&on(Some((0, 0))))).unwrap().work.x, 0);
    assert_eq!(pick_display(&list, Some(&on(None))).unwrap().work.x, 0, "a position saved before: the first of that name");
    assert_eq!(pick_display(&list, Some(&on(Some((9999, 0))))).unwrap().work.x, 0, "moved since: by name");
    assert!(same_display(&list[1], &list[1]));
    assert!(!same_display(&list[0], &list[1]));
}

#[test]
fn a_drop_is_kept_as_a_fraction_of_the_edge() {
    assert_eq!(edge_fraction(360.0, 1440.0), 0.25);
}

#[test]
fn a_drop_is_kept_as_a_fraction_of_the_height_and_defaults_to_the_bottom() {
    assert_eq!(height_fraction(450.0, 900.0), 0.5);
    assert_eq!(height_fraction(-20.0, 900.0), 0.0);
    assert_eq!(height_fraction(5000.0, 900.0), 1.0);
    assert_eq!(height_fraction(f64::NAN, 900.0), 1.0);
    assert_eq!(height_fraction(10.0, 0.0), 1.0);
}

#[test]
fn a_position_saved_before_the_pet_could_move_up_stays_on_the_bottom() {
    let old: PetPosition = serde_json::from_str(r#"{"display":"LG","x":0.4}"#).unwrap();
    assert_eq!(old, PetPosition { display: "LG".into(), x: 0.4, y: 1.0, at: None });
    let placed: PetPosition = serde_json::from_str(r#"{"display":"LG","x":0.4,"y":0.25}"#).unwrap();
    assert_eq!(placed.y, 0.25);
}

#[test]
fn a_position_keeps_where_its_display_was() {
    let placed = PetPosition { display: "LG".into(), x: 0.4, y: 1.0, at: Some((-1920, 0)) };
    let json = serde_json::to_string(&placed).unwrap();
    assert_eq!(serde_json::from_str::<PetPosition>(&json).unwrap(), placed);
}

// A notification that came while the page was still loading reached
// neither the bubble (no listener yet) nor the OS banner (the pet claimed it).
#[test]
fn the_pet_takes_a_notification_only_once_its_page_listens() {
    assert!(can_take(true, false, true));
    assert!(!can_take(true, false, false), "shown, but its page is not listening yet");
    assert!(!can_take(false, false, true), "hidden");
    assert!(!can_take(true, true, true), "behind a full-screen app");
}

#[test]
fn it_keeps_clear_of_a_dock_or_taskbar_that_hides_itself() {
    // 1680 x 1050 pt at 2x, menu bar 30 pt, Dock hidden: the work area
    // reaches the bottom of the display.
    let work = Area { x: 0, y: 60, width: 3360, height: 2040, scale: 2.0 };
    let raised = leave_room_for_hidden_bar(work, 2100, Some(53.0));
    assert_eq!(raised, Area { height: 2040 - 106, ..work });
    assert_eq!(pet_frame(raised).y + pet_frame(raised).height as i32, 2100 - 106, "the window ends above the Dock");
    assert_eq!(leave_room_for_hidden_bar(work, 2100, None), work, "the bar stays up or sits at a side");
    let reserved = Area { height: 1900, ..work };
    assert_eq!(leave_room_for_hidden_bar(reserved, 2100, Some(53.0)), reserved, "the work area already leaves its room");
    assert_eq!(leave_room_for_hidden_bar(work, 2100, Some(f64::NAN)), work);
}

#[test]
fn the_hidden_docks_height_comes_from_its_preferences() {
    assert_eq!(hidden_dock_height(Some("1"), None, Some("35")), Some(53.0));
    assert_eq!(hidden_dock_height(Some("1"), Some("bottom"), None), Some(66.0), "default icon size");
    assert_eq!(hidden_dock_height(Some("0"), None, Some("35")), None, "the Dock stays up");
    assert_eq!(hidden_dock_height(None, None, Some("35")), None, "never hidden");
    assert_eq!(hidden_dock_height(Some("1"), Some("left"), Some("35")), None, "at a side");
    assert_eq!(hidden_dock_height(Some("1"), None, Some("nonsense")), Some(66.0));
    assert_eq!(hidden_dock_height(Some("1"), None, Some("999")), Some(146.0), "clamped");
}

// Every report used to run a poll on the main thread: ten a second
// while the pet walked, with the pointer nowhere near it.
#[test]
fn a_walking_pets_reports_wait_for_the_next_poll() {
    assert!(!fit_needs_poll(false, false, false, false), "the pet only moved along its lane");
    assert!(fit_needs_poll(true, false, false, false), "the first clickable area");
    assert!(fit_needs_poll(false, false, true, false), "a drag started: take clicks everywhere now");
    assert!(fit_needs_poll(false, true, false, false), "a drag ended");
    assert!(fit_needs_poll(false, false, false, true), "the window moved under the pointer");
}

#[test]
fn the_hidden_docks_height_reads_only_what_it_needs() {
    // Most Docks stay up: that used to cost three processes every 15 s.
    let read_with = |prefs: &[(&str, &str)]| {
        let mut asked = Vec::new();
        let height = read_hidden_dock_height(|key| {
            asked.push(key.to_string());
            prefs.iter().find(|(k, _)| *k == key).map(|(_, v)| v.to_string())
        });
        (height, asked)
    };
    assert_eq!(read_with(&[("autohide", "0"), ("tilesize", "35")]), (None, vec!["autohide".to_string()]), "a Dock that stays up is asked one thing");
    assert_eq!(read_with(&[("autohide", "1"), ("orientation", "left")]).1, ["autohide", "orientation"], "at a side its size does not matter");
    assert_eq!(read_with(&[("autohide", "1"), ("tilesize", "35")]), (Some(53.0), vec!["autohide".to_string(), "orientation".to_string(), "tilesize".to_string()]));
}

#[test]
fn a_drop_far_out_is_kept_on_the_edge() {
    assert_eq!(edge_fraction(-50.0, 1440.0), 0.0);
    assert_eq!(edge_fraction(5000.0, 1440.0), 1.0);
    assert_eq!(edge_fraction(10.0, 0.0), 0.3);
}

#[test]
fn a_patch_changes_only_what_it_names_and_keeps_the_position() {
    let placed = PetSettings { position: Some(PetPosition { display: "LG".into(), x: 0.5, y: 0.4, at: None }), ..on() };
    let patch: PetSettingsPatch = serde_json::from_str(r#"{"colour":"blue","size":"large","bubbleKinds":{"inputNeeded":true,"assistantDone":false,"reminderFired":true}}"#).unwrap();
    let next = placed.clone().with(patch);
    assert_eq!(next.colour, PetColour::Blue);
    assert_eq!(next.size, PetSize::Large);
    assert!(!next.bubble_kinds.assistant_done);
    assert_eq!(next.position, placed.position);
    assert_eq!(next.movement, PetMovement::Calm);
}

// The pet page shows notifications and opens sessions; it must not get
// the app windows' grant (access keys, settings, backend switching).
#[test]
fn the_pet_gets_only_its_own_commands() {
    let strings = |v: &serde_json::Value| -> Vec<String> {
        v.as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect()
    };
    let default: serde_json::Value = serde_json::from_str(include_str!("../../capabilities/default.json")).unwrap();
    assert!(!strings(&default["windows"]).contains(&PET_WINDOW.to_string()));
    let pet: serde_json::Value = serde_json::from_str(include_str!("../../capabilities/pet.json")).unwrap();
    assert_eq!(strings(&pet["windows"]), [PET_WINDOW]);
    assert!(pet.get("remote").is_none());
    assert_eq!(
        strings(&pet["permissions"]),
        ["core:event:default", "allow-pet-state", "allow-pet-fit", "allow-pet-open", "allow-pet-dismiss", "allow-pet-drag-end", "allow-pet-menu"],
    );
}

#[test]
fn dismissing_bubbles_reads_their_sessions_once_each() {
    let route = |n: &str, s: &str| Route { notification_id: n.into(), session_id: s.into(), server: ServerId::Bundled, kind: "assistant_done".into() };
    let routes: VecDeque<Route> = [route("n1", "aa-bb"), route("n2", "AABB"), route("n3", "cc")].into_iter().collect();
    let ids = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert_eq!(dismissed_sessions(&routes, &ids(&["n1", "n2", "n3", "unknown"])), ["aa-bb", "cc"]);
    assert!(dismissed_sessions(&routes, &ids(&["reminder-without-session"])).is_empty());
}

// The pet's × used to read the session of a question away, and with it
// the pet's only way back to the question.
#[test]
fn later_on_a_question_never_reads_its_session() {
    let route = |n: &str, s: &str, kind: &str| Route { notification_id: n.into(), session_id: s.into(), server: ServerId::Bundled, kind: kind.into() };
    let routes: VecDeque<Route> = [route("q1", "aa", "input_needed"), route("d1", "bb", "assistant_done")].into_iter().collect();
    let ids = ["q1".to_string(), "d1".to_string()];
    assert_eq!(dismissed_sessions(&routes, &ids), ["bb"]);
}

// A dismissed bubble, a question put off with "Later" too, was seen:
// its server is told once per session so the phone stays quiet.
#[test]
fn dismissed_bubbles_are_reported_seen_to_their_own_server() {
    let other = ServerId::External("http://studio:4082".into());
    let route = |n: &str, s: &str, server: &ServerId, kind: &str| Route { notification_id: n.into(), session_id: s.into(), server: server.clone(), kind: kind.into() };
    let routes: VecDeque<Route> = [
        route("q1", "aa", &ServerId::Bundled, "input_needed"),
        route("d1", "AA", &ServerId::Bundled, "assistant_done"),
        route("d2", "bb", &other, "assistant_done"),
    ]
    .into_iter()
    .collect();
    let ids = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert_eq!(seen_sessions(&routes, &ids(&["q1", "d1", "d2", "unknown"])), [("aa".to_string(), ServerId::Bundled), ("bb".to_string(), other)]);
    assert!(seen_sessions(&routes, &ids(&["reminder-without-session"])).is_empty());
    let many: Vec<String> = (0..MAX_ROUTES + 5).map(|_| "q1".to_string()).collect();
    assert_eq!(seen_sessions(&routes, &many).len(), 1);
}

#[test]
fn a_question_bubble_carries_the_id_the_server_holds() {
    let body = serde_json::json!({ "question": { "id": "q-1", "questions": [{ "question": "Use which account?", "options": [{ "label": "Work" }, { "label": "Auto" }] }] } });
    let question = crate::answers::parse_question(&body).unwrap();
    let bubble = bubble_from_request("input_needed", Some("n1"), Some("s1"), "Needs you · api", "Use which account?", None);
    let asked = with_open_question(bubble, &question);
    assert_eq!(asked.question_id.as_deref(), Some("q-1"));
    assert_eq!(asked.body, "Use which account?");

    // An empty notification body takes the question's own text.
    let silent = with_open_question(bubble_from_request("input_needed", Some("n2"), Some("s1"), "Needs you", "", None), &question);
    assert_eq!(silent.body, "Use which account?");

    let json = serde_json::to_value(&asked).unwrap();
    assert_eq!(json["questionId"], "q-1");
    assert!(json.get("choices").is_none(), "the pet answers nothing in place");
}

#[test]
fn menu_ids_round_trip_and_ignore_other_items() {
    for action in [
        PetMenuAction::Open("n-1"),
        PetMenuAction::Clear,
        PetMenuAction::Movement(PetMovement::Still),
        PetMenuAction::Movement(PetMovement::Calm),
        PetMenuAction::Movement(PetMovement::Playful),
        PetMenuAction::Movement(PetMovement::Chaotic),
        PetMenuAction::Character(PetCharacter::Cat),
        PetMenuAction::Character(PetCharacter::Duck),
        PetMenuAction::Character(PetCharacter::Crab),
        PetMenuAction::Home,
        PetMenuAction::Display(0),
        PetMenuAction::Display(3),
    ] {
        assert_eq!(parse_menu_id(&menu_id(action)), Some(action));
    }
    assert_eq!(parse_menu_id("pet:display:x"), None);
    assert_eq!(parse_menu_id("pet:open:a:b"), Some(PetMenuAction::Open("a:b")), "ids may hold colons");
    for other in ["pet:open:", "pet:movement:fast", "pet:movement", "pet:character:dog", "pet:character", "show", "toggle_pet", "island:open:s1", ""] {
        assert_eq!(parse_menu_id(other), None, "{other}");
    }
}

#[test]
fn a_character_is_saved_by_name_and_the_cat_stays_the_default() {
    assert_eq!(PetSettings::default().character, PetCharacter::Cat);
    let duck: PetSettings = serde_json::from_str(r#"{"enabled": true, "character": "duck"}"#).unwrap();
    assert_eq!(duck.character, PetCharacter::Duck);
    assert_eq!(serde_json::to_value(PetCharacter::Crab).unwrap(), "crab");
}

#[test]
fn the_menu_lists_the_newest_unread_with_short_titles() {
    let unread: Vec<MenuUnread> = (0..8).map(|i| MenuUnread { id: format!("n{i}"), title: format!("Done · web {i}") }).collect();
    let rows = unread_rows(&unread, |id| id != "n1");
    assert_eq!(rows.len(), 6, "capped");
    assert_eq!(rows[0], ("n0".into(), "Done · web 0".into(), true));
    assert!(!rows[1].2, "a reminder with no session cannot be opened");

    let long = [MenuUnread { id: "x".into(), title: "a".repeat(80) }, MenuUnread { id: "y".into(), title: "  ".into() }];
    let rows = unread_rows(&long, |_| true);
    assert_eq!(rows[0].1.chars().count(), 48);
    assert!(rows[0].1.ends_with('…'));
    assert_eq!(rows[1].1, "Notification");
}

// A question the status listed while the pet was hidden has no
// notification route; the bubble opened it and the menu greyed it out.
#[test]
fn the_menu_opens_every_question_the_bubble_opens() {
    let session_of = |key: &str| (key == "s1").then(|| ("session-1".to_string(), ServerId::Bundled));
    let listed = format!("{WAITING_PREFIX}s1:q1");
    assert_eq!(bubble_route(&[], &listed, session_of).map(|r| r.session_id).as_deref(), Some("session-1"));
    assert!(menu_openable(&[], &listed, session_of), "the bubble opens it, so the menu must too");

    let notified = [Route { notification_id: "n1".into(), session_id: "session-2".into(), server: ServerId::Bundled, kind: "assistant_done".into() }];
    assert!(menu_openable(&notified, "n1", session_of));
    // Its session is gone from the list: neither can open it.
    let gone = format!("{WAITING_PREFIX}s9:q1");
    assert!(bubble_route(&[], &gone, session_of).is_none());
    assert!(!menu_openable(&[], &gone, session_of));
}

// Hidden because OpenAgentd is in front, the pet ticked every second and
// spawned `defaults` every 15 s; the focus event shows it again.
#[test]
fn a_pet_hidden_for_openagentd_in_front_waits_for_focus_to_change() {
    assert_eq!(hidden_poll(true, false), None);
    assert_eq!(hidden_poll(false, false), Some(POLL_HIDDEN), "a full-screen app in front is polled for");
    assert_eq!(hidden_poll(true, true), Some(POLL_HIDDEN), "shown in front anyway: hidden for another reason");
}

/// The measurement behind "idle pet shows fewer wakeups": an hour with the
/// pet hidden while OpenAgentd is in front, counted with the watch's own
/// interval before (v3.66.0: POLL_HIDDEN, and the Dock settings read every
/// BAR_EVERY) and after. Run with `-- --nocapture` to see the table.
#[test]
fn an_idle_hour_hidden_in_front_wakes_the_pet_far_less() {
    let hour = Duration::from_secs(3600);
    let ticks_before = (hour.as_secs() / POLL_HIDDEN.as_secs()) as u32;
    let bar_reads_before = (hour.as_secs() / BAR_EVERY.as_secs()) as u32;
    let ticks_after = match hidden_poll(true, false) {
        Some(every) => (hour.as_secs_f64() / every.as_secs_f64()) as u32,
        None => 0,
    };
    // The Dock settings are only read while the pet is on screen.
    let bar_reads_after = if bar_read_while(false) { bar_reads_before } else { 0 };
    println!("idle hour, pet hidden   before  after");
    println!("  watch ticks           {ticks_before:>6}  {ticks_after:>5}");
    println!("  Dock settings reads   {bar_reads_before:>6}  {bar_reads_after:>5}");
    assert_eq!((ticks_after, bar_reads_after), (0, 0));
}

// A pet stranded off screen after a display change could only be brought
// back from Settings; the menu now offers each display, two of one model
// told apart by a number.
#[test]
fn the_menu_names_each_display_and_ticks_the_pets() {
    let display = |name: &str, x: i32| DisplayInfo { name: name.into(), work: Area { x, y: 0, width: 100, height: 100, scale: 1.0 }, bottom: 100 };
    let list = [display("Built-in Retina Display", 0), display("DELL U2723QE", 100), display("DELL U2723QE", 200)];
    let on = PetPosition { display: "DELL U2723QE".into(), x: 0.5, y: 1.0, at: Some((200, 0)) };
    assert_eq!(
        display_rows(&list, Some(&on)),
        [
            (0, "Built-in Retina Display".to_string(), false),
            (1, "DELL U2723QE (1)".to_string(), false),
            (2, "DELL U2723QE (2)".to_string(), true),
        ]
    );
    assert!(display_rows(&list, None)[0].2, "no saved place: the primary display");
    assert!(display_rows(&list[..1], None).is_empty(), "one display: nothing to choose");
}

#[test]
fn showing_on_a_display_puts_the_pet_on_its_bottom_edge_there() {
    let lg = DisplayInfo { name: "LG".into(), work: Area { x: -1920, y: 0, width: 1920, height: 1080, scale: 1.0 }, bottom: 1080 };
    assert_eq!(position_on(&lg), PetPosition { display: "LG".into(), x: 0.5, y: 1.0, at: Some((-1920, 0)) });
}
