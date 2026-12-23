//! The app icon badge: the number of items that need the person, the count
//! the page shows in its tab title. The page sends it (`shell_badge_set`)
//! each time it changes; the shell keeps no count of its own. macOS shows it
//! on the Dock icon; zero clears it.

use tauri::WebviewWindow;

use crate::node::node_bridge::{validate_window, BridgeError, BridgeErrorReason};

/// The largest count the page sends (`MAX_SHELL_BADGE_COUNT` of the SDK).
const MAX_BADGE_COUNT: u32 = 9999;

/// The badge a count shows: none for zero, and a refusal past the bound.
fn badge_of(count: u32) -> Result<Option<i64>, BridgeError> {
    if count > MAX_BADGE_COUNT {
        return Err(BridgeError::new(
            BridgeErrorReason::BoundsExceeded,
            "The app badge refused the page's count.",
        ));
    }
    Ok((count > 0).then_some(i64::from(count)))
}

/// Shows `count` on the app icon, or clears it at zero. A count that is not
/// a whole number from zero fails to decode before this runs.
#[tauri::command]
pub fn shell_badge_set(window: WebviewWindow, count: u32) -> Result<(), BridgeError> {
    validate_window(&window)?;
    let badge = badge_of(count)?;
    window.set_badge_count(badge).map_err(|_| {
        BridgeError::new(
            BridgeErrorReason::PlatformUnsupported,
            "The shell could not show the app badge.",
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zero_clears_the_badge_and_a_count_shows_as_itself() {
        assert_eq!(badge_of(0).ok(), Some(None));
        assert_eq!(badge_of(1).ok(), Some(Some(1)));
        assert_eq!(badge_of(MAX_BADGE_COUNT).ok(), Some(Some(9999)));
    }

    #[test]
    fn a_count_past_the_bound_is_refused() {
        let refused = badge_of(MAX_BADGE_COUNT + 1)
            .err()
            .map(|error| error.reason);
        assert!(matches!(refused, Some(BridgeErrorReason::BoundsExceeded)));
        assert!(badge_of(u32::MAX).is_err());
    }
}
