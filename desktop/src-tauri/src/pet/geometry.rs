//! The pet's placement and hit testing: pure functions of the display, the
//! window frame and the page's hit areas, in physical or CSS pixels.

use serde::{Deserialize, Serialize};

use super::settings::{bottom_edge, PetPosition, PetSize};
use super::NEAR;

/// A display's work area (without the Dock or taskbar), in physical pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

impl Area {
    pub(super) fn contains(&self, x: f64, y: f64) -> bool {
        x >= f64::from(self.x)
            && x < f64::from(self.x) + f64::from(self.width)
            && y >= f64::from(self.y)
            && y < f64::from(self.y) + f64::from(self.height)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct DisplayInfo {
    pub name: String,
    pub work: Area,
    /// The display's bottom edge (physical), Dock or taskbar included.
    pub bottom: i32,
}

/// The display the pet lives on: the one it was dropped on (by name and
/// place, then by name alone), else the primary one (listed first by the
/// caller).
pub fn pick_display<'a>(displays: &'a [DisplayInfo], saved: Option<&PetPosition>) -> Option<&'a DisplayInfo> {
    saved
        .and_then(|saved| {
            let named = |d: &&DisplayInfo| d.name == saved.display;
            displays
                .iter()
                .filter(named)
                .find(|d| saved.at == Some((d.work.x, d.work.y)))
                .or_else(|| displays.iter().find(named))
        })
        .or_else(|| displays.first())
}

/// One display, by name and place: two of one model share a name.
pub fn same_display(a: &DisplayInfo, b: &DisplayInfo) -> bool {
    a.name == b.name && (a.work.x, a.work.y) == (b.work.x, b.work.y)
}

/// The pet window's frame: the whole work area, in physical pixels.
pub fn pet_frame(work: Area) -> Area {
    let scale = if work.scale.is_finite() && work.scale > 0.0 { work.scale } else { 1.0 };
    Area { scale, ..work }
}

// ── The window's frame ──────────────────────────────────────────────────────

/// The pet's height at medium size in CSS px (`PET_HEIGHT` in `state.ts`).
const PET_HEIGHT: f64 = 48.0;
/// Room the window keeps above the pet (its marks, its poke reply) and
/// below its feet, in CSS px (`FRAME_ABOVE`, `FRAME_BELOW` in `state.ts`).
const FRAME_ABOVE: f64 = 56.0;
const FRAME_BELOW: f64 = 12.0;
/// The smallest window, in physical px.
pub(super) const MIN_FRAME: u32 = 16;

/// The pet's size against medium (`SIZE_SCALE` in `state.ts`).
pub fn size_scale(size: PetSize) -> f64 {
    match size {
        PetSize::Small => 0.75,
        PetSize::Medium => 1.0,
        PetSize::Large => 1.4,
    }
}

/// How big the page's world is: the work area, in CSS pixels.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct PageSize {
    pub width: f64,
    pub height: f64,
}

/// The window's frame inside the work area, in the page's CSS pixels.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct PageFrame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// The work area in CSS pixels.
pub fn page_size(work: &Area) -> PageSize {
    let scale = pet_frame(*work).scale;
    PageSize { width: f64::from(work.width) / scale, height: f64::from(work.height) / scale }
}

/// One axis of a frame: `start` and `len` (CSS px) rounded to physical
/// pixels inside `0..total`, at least [`MIN_FRAME`] long.
fn frame_axis(start: f64, len: f64, total: u32, scale: f64) -> (u32, u32) {
    let total = f64::from(total);
    let a = (start * scale).round().clamp(0.0, total);
    let b = ((start + len) * scale).round().clamp(0.0, total);
    let (a, mut b) = (a.min(b), a.max(b));
    let min = f64::from(MIN_FRAME).min(total);
    let mut a = a;
    if b - a < min {
        b = (a + min).min(total);
        a = (b - min).max(0.0);
    }
    (a as u32, (b - a) as u32)
}

/// The window's frame, in physical screen pixels, for the frame the page
/// asks for (CSS px in the work area): clamped to the work area and rounded
/// to whole pixels. While dragging, or without a usable request, it is the
/// whole work area, so the pet can be dropped anywhere.
pub fn window_frame(request: Option<&HitRect>, work: &Area, dragging: bool) -> Area {
    let work = pet_frame(*work);
    let Some(r) = request.filter(|r| r.is_valid() && !dragging) else {
        return work;
    };
    let (x, width) = frame_axis(r.x, r.width, work.width, work.scale);
    let (y, height) = frame_axis(r.y, r.height, work.height, work.scale);
    Area { x: work.x + x as i32, y: work.y + y as i32, width, height, scale: work.scale }
}

/// The window's frame in the page's CSS pixels, from its place on screen.
pub fn page_frame(window: &Area, work: &Area) -> PageFrame {
    let scale = pet_frame(*work).scale;
    PageFrame {
        x: f64::from(window.x - work.x) / scale,
        y: f64::from(window.y - work.y) / scale,
        width: f64::from(window.width) / scale,
        height: f64::from(window.height) / scale,
    }
}

/// The lane the window starts with, before the page has said what it needs:
/// the full width, around the pet's saved feet height (default: the bottom).
pub fn initial_request(position: Option<&PetPosition>, size: PetSize, work: &Area) -> HitRect {
    let area = page_size(work);
    let fraction = position.map(|p| p.y).filter(|y| y.is_finite()).unwrap_or_else(bottom_edge).clamp(0.0, 1.0);
    let feet = fraction * area.height;
    let top = (feet - PET_HEIGHT * size_scale(size) - FRAME_ABOVE).max(0.0).round();
    let bottom = (feet + FRAME_BELOW).min(area.height).round();
    HitRect { x: 0.0, y: top, width: area.width, height: (bottom - top).max(0.0) }
}

/// A Dock or taskbar that hides itself leaves the work area reaching the
/// bottom of the display, and pops up over whatever walks there. Keep its
/// room (`bar_height`, logical px) clear when nothing is reserved at the
/// bottom already.
pub fn leave_room_for_hidden_bar(work: Area, display_bottom: i32, bar_height: Option<f64>) -> Area {
    let Some(bar) = bar_height.filter(|h| h.is_finite() && *h > 0.0) else {
        return work;
    };
    if work.y + (work.height as i32) < display_bottom {
        return work;
    }
    let scale = if work.scale.is_finite() && work.scale > 0.0 { work.scale } else { 1.0 };
    let reserve = ((bar * scale).round() as u32).min(work.height / 2);
    Area { height: work.height - reserve, ..work }
}

/// The macOS Dock's height while it hides itself at the bottom of the
/// screen, from its preferences (`defaults read com.apple.dock …`); None
/// when it stays up (the work area already leaves its room) or sits at a
/// side.
#[cfg(any(target_os = "macos", test))]
pub fn hidden_dock_height(autohide: Option<&str>, orientation: Option<&str>, tilesize: Option<&str>) -> Option<f64> {
    /// Icon size when the user never changed it, and the Dock's padding
    /// around its icons.
    const DEFAULT_TILE: f64 = 48.0;
    const PADDING: f64 = 18.0;
    let autohide = matches!(autohide.map(str::trim), Some("1" | "true" | "YES"));
    let bottom = orientation.map(str::trim).map_or(true, |o| o == "bottom");
    if !autohide || !bottom {
        return None;
    }
    let tile = tilesize.and_then(|t| t.trim().parse::<f64>().ok()).filter(|t| t.is_finite()).unwrap_or(DEFAULT_TILE);
    Some(tile.clamp(16.0, 128.0) + PADDING)
}

/// [`hidden_dock_height`] from a reader of the Dock's preferences (`read`
/// runs one `defaults` process a key), asking only as far as the answer
/// needs: a Dock that stays up, as most do, is asked one thing.
#[cfg(any(target_os = "macos", test))]
pub fn read_hidden_dock_height(mut read: impl FnMut(&str) -> Option<String>) -> Option<f64> {
    let autohide = read("autohide");
    hidden_dock_height(autohide.as_deref(), None, None)?;
    let orientation = read("orientation");
    hidden_dock_height(autohide.as_deref(), orientation.as_deref(), None)?;
    hidden_dock_height(autohide.as_deref(), orientation.as_deref(), read("tilesize").as_deref())
}

/// A screen point (physical) in the pet window's CSS pixels.
pub fn local_point(strip: &Area, x: f64, y: f64) -> (f64, f64) {
    ((x - f64::from(strip.x)) / strip.scale, (y - f64::from(strip.y)) / strip.scale)
}

/// A clickable area of the page (the pet, a bubble), in CSS pixels.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
pub struct HitRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl HitRect {
    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && x <= self.x + self.width && y >= self.y && y <= self.y + self.height
    }

    pub(super) fn is_valid(&self) -> bool {
        [self.x, self.y, self.width, self.height].iter().all(|v| v.is_finite()) && self.width >= 0.0 && self.height >= 0.0
    }
}

/// Whether the strip should take clicks at this pointer position.
pub fn takes_clicks(hits: &[HitRect], capture: bool, point: Option<(f64, f64)>) -> bool {
    capture || point.is_some_and(|(x, y)| hits.iter().any(|h| h.contains(x, y)))
}

/// Whether the pointer is close enough to the pet or a bubble to poll often.
pub fn near_hits(hits: &[HitRect], capture: bool, point: Option<(f64, f64)>) -> bool {
    capture
        || point.is_some_and(|(x, y)| {
            hits.iter().any(|h| x >= h.x - NEAR && x <= h.x + h.width + NEAR && y >= h.y - NEAR && y <= h.y + h.height + NEAR)
        })
}

/// The pointer, when it is near the pet itself (the first hit area): the
/// page turns the pet to look at it, and pounces at it.
pub fn pointer_near_pet(hits: &[HitRect], point: Option<(f64, f64)>) -> Option<(f64, f64)> {
    let pet = hits.first()?;
    point.filter(|&(x, y)| x >= pet.x - NEAR && x <= pet.x + pet.width + NEAR && y >= pet.y - NEAR && y <= pet.y + pet.height + NEAR)
}

// ── Other windows ───────────────────────────────────────────────────────────

/// Another app's window on screen, in physical screen pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ScreenWindow {
    pub id: u64,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Another app's window in the page's CSS pixels: the page picks the top
/// edges the pet can stand on.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct PageWindow {
    pub id: u64,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Smaller windows (palettes, popups) are no place to stand, in CSS px.
const MIN_WINDOW: (f64, f64) = (120.0, 60.0);
/// Front windows sent to the page, at most.
const MAX_WINDOWS: usize = 24;
/// The windows over the pet's area, front first, in the page's CSS pixels
/// and rounded to whole pixels (so an unmoved window compares equal).
pub fn page_windows(windows: &[ScreenWindow], strip: &Area) -> Vec<PageWindow> {
    let (area_w, area_h) = (f64::from(strip.width) / strip.scale, f64::from(strip.height) / strip.scale);
    windows
        .iter()
        .filter(|w| [w.x, w.y, w.width, w.height].iter().all(|v| v.is_finite()))
        .map(|w| {
            let (x, y) = local_point(strip, w.x, w.y);
            PageWindow { id: w.id, x: x.round(), y: y.round(), width: (w.width / strip.scale).round(), height: (w.height / strip.scale).round() }
        })
        .filter(|w| w.width >= MIN_WINDOW.0 && w.height >= MIN_WINDOW.1)
        .filter(|w| w.x < area_w && w.x + w.width > 0.0 && w.y < area_h && w.y + w.height > 0.0)
        .take(MAX_WINDOWS)
        .collect()
}

/// Where across the display a drop at `x` lands, as a 0..1 fraction.
pub fn edge_fraction(x: f64, width: f64) -> f64 {
    if !x.is_finite() || !width.is_finite() || width <= 0.0 {
        return 0.3;
    }
    (x / width).clamp(0.0, 1.0)
}

/// How far down the display a drop with the feet at `y` lands, as a 0..1
/// fraction (unknown: the bottom).
pub fn height_fraction(y: f64, height: f64) -> f64 {
    if !y.is_finite() || !height.is_finite() || height <= 0.0 {
        return bottom_edge();
    }
    (y / height).clamp(0.0, 1.0)
}
