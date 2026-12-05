//! The pet's settings: what Settings → Desktop saves (`desktop-pet.json`).

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PetCharacter {
    #[default]
    Cat,
    Duck,
    Crab,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PetColour {
    #[default]
    Orange,
    Paper,
    Bark,
    Blue,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PetSize {
    Small,
    #[default]
    Medium,
    Large,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PetMovement {
    /// Stays where it was dropped.
    Still,
    #[default]
    Calm,
    Playful,
    /// Playful, and runs about (zoomies) now and then.
    Chaotic,
}

/// Which notification kinds use the bubble; the others keep the banner.
/// Settings saved before v3.55.0 also hold `reminderFired`, a kind no
/// server ever sent: it is ignored on read and no longer written.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BubbleKinds {
    pub input_needed: bool,
    pub assistant_done: bool,
}

impl Default for BubbleKinds {
    fn default() -> Self {
        Self { input_needed: true, assistant_done: true }
    }
}

impl BubbleKinds {
    pub(super) fn allows(&self, kind: &str) -> bool {
        match kind {
            "input_needed" => self.input_needed,
            "assistant_done" => self.assistant_done,
            _ => false,
        }
    }
}

/// Where the pet was last dropped: the display (by name), how far across
/// it, 0 (left) to 1 (right), and the height its feet stand at, 0 (top) to
/// 1 (bottom). Settings saved before it could move up lack `y`: the bottom.
/// `at` is the display's work-area origin: two monitors of one model share
/// a name, and it tells them apart (missing in settings saved before).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PetPosition {
    pub display: String,
    pub x: f64,
    #[serde(default = "bottom_edge")]
    pub y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<(i32, i32)>,
}

pub(super) fn bottom_edge() -> f64 {
    1.0
}

/// What the user chose in Settings → Desktop (`desktop-pet.json`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PetSettings {
    pub enabled: bool,
    pub character: PetCharacter,
    pub colour: PetColour,
    pub size: PetSize,
    pub movement: PetMovement,
    /// Show notifications in the bubble instead of the system banner.
    pub bubbles: bool,
    pub bubble_kinds: BubbleKinds,
    /// Also show while an OpenAgentd window is in front.
    pub show_when_frontmost: bool,
    /// Jump onto other apps' windows (when playful or chaotic).
    pub climb: bool,
    pub position: Option<PetPosition>,
}

impl Default for PetSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            character: PetCharacter::Cat,
            colour: PetColour::Orange,
            size: PetSize::Medium,
            movement: PetMovement::Calm,
            bubbles: true,
            bubble_kinds: BubbleKinds::default(),
            show_when_frontmost: false,
            climb: true,
            position: None,
        }
    }
}

/// A partial update from Settings; absent fields keep their value. The
/// position only changes by dragging the pet.
#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetSettingsPatch {
    pub enabled: Option<bool>,
    pub character: Option<PetCharacter>,
    pub colour: Option<PetColour>,
    pub size: Option<PetSize>,
    pub movement: Option<PetMovement>,
    pub bubbles: Option<bool>,
    pub bubble_kinds: Option<BubbleKinds>,
    pub show_when_frontmost: Option<bool>,
    pub climb: Option<bool>,
}

impl PetSettings {
    pub fn with(self, patch: PetSettingsPatch) -> Self {
        Self {
            enabled: patch.enabled.unwrap_or(self.enabled),
            character: patch.character.unwrap_or(self.character),
            colour: patch.colour.unwrap_or(self.colour),
            size: patch.size.unwrap_or(self.size),
            movement: patch.movement.unwrap_or(self.movement),
            bubbles: patch.bubbles.unwrap_or(self.bubbles),
            bubble_kinds: patch.bubble_kinds.unwrap_or(self.bubble_kinds),
            show_when_frontmost: patch.show_when_frontmost.unwrap_or(self.show_when_frontmost),
            climb: patch.climb.unwrap_or(self.climb),
            position: self.position,
        }
    }
}
