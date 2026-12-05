//! Where the island sits: screen and notch geometry, the canvas and pill
//! frames, and the pointer's position over the canvas. Pure arithmetic over
//! [`ScreenInfo`]; AppKit is read in `native.rs`.

use std::time::Duration;

use serde::Serialize;

/// Island size when the screen has no notch: a pill this wide, as tall as
/// the menu bar (or this tall when the menu bar is hidden).
pub(super) const FALLBACK_PILL_WIDTH: f64 = 200.0;
pub(super) const FALLBACK_MENU_BAR_HEIGHT: f64 = 24.0;
/// The transparent window the pill animates inside, in points. The pill
/// never grows past it.
pub const CANVAS_WIDTH: f64 = 460.0;
pub const CANVAS_HEIGHT: f64 = 380.0;
pub(super) const MIN_SIZE: f64 = 16.0;

/// How often the pointer is checked: over the pill (row hover follows it),
/// elsewhere while the island is up, and while it is hidden.
pub(super) const POINTER_POLL_INSIDE: Duration = Duration::from_millis(40);
pub(super) const POINTER_POLL: Duration = Duration::from_millis(80);
/// Far from the canvas (more than [`POINTER_NEAR`] away) the pointer needs a
/// few readings to get there, so it is read half as often.
pub(super) const POINTER_FAR_POLL: Duration = Duration::from_millis(160);
/// Far away and still for [`POINTER_STILL_AFTER`] readings: read less often
/// still, short enough that a hover from afar is caught in time.
pub(super) const POINTER_IDLE_POLL: Duration = Duration::from_millis(400);
pub(super) const POINTER_STILL_AFTER: u32 = 10;

const POINTER_NEAR: f64 = 240.0;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotchGeometry {
    pub has_notch: bool,
    pub width: f64,
    pub height: f64,
}

impl Default for NotchGeometry {
    fn default() -> Self {
        Self { has_notch: false, width: FALLBACK_PILL_WIDTH, height: FALLBACK_MENU_BAR_HEIGHT }
    }
}

/// A rectangle in AppKit screen coordinates (origin bottom-left, points).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    /// Whether a point is inside, edges included.
    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && x <= self.x + self.width && y >= self.y && y <= self.y + self.height
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ScreenInfo {
    pub frame: Rect,
    /// Top edge of the area below the menu bar.
    pub visible_top: f64,
    /// `safeAreaInsets.top`: the notch height, 0 without one (or before macOS 12).
    pub safe_top: f64,
    /// Widths of the menu bar areas left and right of the notch.
    pub aux_left_width: f64,
    pub aux_right_width: f64,
    /// Device pixels per point (`backingScaleFactor`): 2 on every notched panel.
    pub scale: f64,
}

impl ScreenInfo {
    fn has_notch(&self) -> bool {
        self.safe_top > 0.0 && self.aux_left_width > 0.0 && self.aux_right_width > 0.0
    }
}

/// The built-in (notched) display if there is one, else the primary display,
/// which AppKit lists first.
pub fn pick_screen(screens: &[ScreenInfo]) -> Option<ScreenInfo> {
    screens.iter().find(|s| s.has_notch()).or_else(|| screens.first()).copied()
}

pub fn notch_geometry(screen: &ScreenInfo) -> NotchGeometry {
    if screen.has_notch() {
        let width = (screen.frame.width - screen.aux_left_width - screen.aux_right_width).max(0.0);
        return NotchGeometry { has_notch: true, width, height: screen.safe_top };
    }
    let menu_bar = screen.frame.y + screen.frame.height - screen.visible_top;
    let height = if menu_bar > 0.0 { menu_bar } else { FALLBACK_MENU_BAR_HEIGHT };
    NotchGeometry { has_notch: false, width: FALLBACK_PILL_WIDTH, height }
}

/// Whether the shown island is in the wrong place or the wrong shape for
/// the displays as they are now (one was plugged in, unplugged, rearranged
/// or changed resolution).
pub fn display_changed(canvas: &Rect, geometry: &NotchGeometry, screens: &[ScreenInfo]) -> bool {
    pick_screen(screens).is_some_and(|screen| island_frame(&screen, CANVAS_WIDTH, CANVAS_HEIGHT) != *canvas || notch_geometry(&screen) != *geometry)
}

/// Clamp a pill size the webview asked for to the canvas.
pub fn fit_size(width: f64, height: f64) -> (f64, f64) {
    let clamp = |value: f64, max: f64| if value.is_finite() { value.clamp(MIN_SIZE, max) } else { MIN_SIZE };
    (clamp(width, CANVAS_WIDTH).ceil(), clamp(height, CANVAS_HEIGHT).ceil())
}

/// A box centred on the notch (or the screen), flush with the top: the
/// canvas, or the pill inside it. Its left edge lands on a whole device
/// pixel, not a whole point: a notch an odd number of points wide (185 on a
/// 14" MacBook Pro) has its centre on a half point, and rounding to whole
/// points left the pill 0.5 pt past one side of the notch, a black sliver.
pub fn island_frame(screen: &ScreenInfo, width: f64, height: f64) -> Rect {
    let (width, height) = fit_size(width, height);
    let center = if screen.has_notch() {
        let notch = notch_geometry(screen).width;
        screen.frame.x + screen.aux_left_width + notch / 2.0
    } else {
        screen.frame.x + screen.frame.width / 2.0
    };
    let scale = if screen.scale.is_finite() && screen.scale >= 1.0 { screen.scale } else { 1.0 };
    Rect {
        x: ((center - width / 2.0) * scale).round() / scale,
        y: screen.frame.y + screen.frame.height - height,
        width,
        height,
    }
}

/// The pill's frame: [`island_frame`] moved sideways by `shift` (negative is
/// left), held inside the canvas. Today's island keeps its pill centred
/// (shift 0); the shift stays for a webview that still sends one.
pub fn pill_frame(screen: &ScreenInfo, width: f64, height: f64, shift: f64) -> Rect {
    let mut pill = island_frame(screen, width, height);
    let room = ((CANVAS_WIDTH - pill.width) / 2.0).max(0.0);
    if shift.is_finite() {
        pill.x += shift.clamp(-room, room).round();
    }
    pill
}

/// The pointer over the canvas, in CSS pixels from its top-left corner.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct PointerPayload {
    pub inside: bool,
    pub x: f64,
    pub y: f64,
}

/// Screen point (origin bottom-left) to canvas CSS pixels (origin top-left).
pub fn canvas_point(canvas: &Rect, x: f64, y: f64) -> (f64, f64) {
    (x - canvas.x, canvas.y + canvas.height - y)
}

/// How long until the pointer is read again while the canvas is up: often
/// over the pill (hover), every [`POINTER_POLL`] near it, and less often far
/// away, so a shown island costs few wakeups while you work elsewhere.
/// `still` counts the readings in a row the pointer has not moved.
pub fn pointer_poll_interval(canvas: &Rect, pointer: Option<PointerPayload>, still: u32) -> Duration {
    match pointer {
        Some(p) if p.inside => POINTER_POLL_INSIDE,
        // Canvas coordinates: y grows downwards from the top of the screen.
        Some(p) if p.x < -POINTER_NEAR || p.x > canvas.width + POINTER_NEAR || p.y > canvas.height + POINTER_NEAR => {
            if still >= POINTER_STILL_AFTER {
                POINTER_IDLE_POLL
            } else {
                POINTER_FAR_POLL
            }
        }
        _ => POINTER_POLL,
    }
}
