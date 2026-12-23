//! The native folder chooser the New Project sheet offers.
//!
//! The renderer asks for a folder; Rust shows the system's own chooser as a
//! sheet on the reviewed Maia window and answers the chosen folder's
//! absolute path, or none when the person cancels. Only the person's choice
//! in the native sheet produces a path: the renderer cannot name one here.
//! One chooser is open at a time, and an unanswered one closes itself.

use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::{State, WebviewWindow};

use crate::node::node_bridge::{validate_window, BridgeError, BridgeErrorReason};

/// Seconds before an unanswered chooser closes itself as a cancel.
pub(crate) const FOLDER_PICK_WINDOW_SECONDS: u32 = 300;
/// The Node's bound on a local path, in characters (`MAX_PATH_CHARACTERS`).
const MAX_FOLDER_PATH_CHARACTERS: usize = 4_096;

/// What the native chooser answered.
#[derive(Debug, Eq, PartialEq)]
pub(crate) enum PickerOutcome {
    Chosen(String),
    Cancelled,
    Unavailable,
}

pub(crate) type PickerReply = Box<dyn FnOnce(PickerOutcome) + Send + 'static>;

/// A native surface that shows one chooser. It calls `reply` at most once;
/// dropping `reply` without calling it means the chooser was unavailable.
pub(crate) trait FolderSurface: Sync {
    fn present(&self, reply: PickerReply);
}

/// The renderer's answer: the chosen folder, or `null` for a cancel.
#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct FolderPick {
    path: Option<String>,
}

/// Process-wide chooser state: whether one is open.
#[derive(Default)]
pub struct FolderPickerGate {
    open: Arc<Mutex<bool>>,
}

/// Frees the gate's one slot when the chooser answers or goes away.
struct OpenRelease(Arc<Mutex<bool>>);

impl Drop for OpenRelease {
    fn drop(&mut self) {
        if let Ok(mut open) = self.0.lock() {
            *open = false;
        }
    }
}

impl FolderPickerGate {
    /// Shows the chooser and waits for the person's answer.
    pub(crate) async fn pick(
        &self,
        surface: &dyn FolderSurface,
    ) -> Result<FolderPick, BridgeError> {
        {
            let Ok(mut open) = self.open.lock() else {
                return Err(unavailable());
            };
            if *open {
                return Err(BridgeError::new(
                    BridgeErrorReason::Saturated,
                    "A folder chooser is already open.",
                ));
            }
            *open = true;
        }
        let release = OpenRelease(Arc::clone(&self.open));
        let (sender, mut receiver) = tauri::async_runtime::channel(1);
        surface.present(Box::new(move |outcome| {
            let _release = release;
            let _ = sender.try_send(outcome);
        }));
        match receiver.recv().await {
            Some(PickerOutcome::Chosen(path)) => match chosen_path(path) {
                Some(path) => Ok(FolderPick { path: Some(path) }),
                None => Err(BridgeError::new(
                    BridgeErrorReason::ResponseInvalid,
                    "The chosen folder has a path Maia cannot use.",
                )),
            },
            Some(PickerOutcome::Cancelled) => Ok(FolderPick { path: None }),
            Some(PickerOutcome::Unavailable) | None => Err(unavailable()),
        }
    }
}

fn unavailable() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::PlatformUnsupported,
        "The folder chooser is unavailable.",
    )
}

/// An absolute path of at most the Node's bound, with no NUL or other
/// control character; anything else is no answer.
fn chosen_path(path: String) -> Option<String> {
    let valid = path.starts_with('/')
        && path.chars().count() <= MAX_FOLDER_PATH_CHARACTERS
        && !path.chars().any(char::is_control);
    valid.then_some(path)
}

/// Whether this platform offers the chooser: macOS alone today.
pub(crate) const fn offered() -> bool {
    cfg!(target_os = "macos")
}

/// The system chooser attached to the reviewed Maia window.
struct WindowFolderSurface {
    window: WebviewWindow,
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{PickerOutcome, PickerReply, FOLDER_PICK_WINDOW_SECONDS};
    use std::ffi::{c_char, c_int, c_uint, c_void, CStr};

    type PickedCallback = extern "C" fn(*mut c_void, *const c_char);

    extern "C" {
        fn maia_present_folder_picker(
            window: *mut c_void,
            timeout_seconds: c_uint,
            context: *mut c_void,
            finished: PickedCallback,
        ) -> c_int;
    }

    extern "C" fn folder_picked(context: *mut c_void, path: *const c_char) {
        // SAFETY: `context` is the box leaked in `present`; AppKit calls this
        // completion exactly once, so ownership returns here once.
        let reply = unsafe { Box::from_raw(context.cast::<PickerReply>()) };
        if path.is_null() {
            reply(PickerOutcome::Cancelled);
            return;
        }
        // SAFETY: a NUL-terminated file system path AppKit keeps alive for
        // this call; it is copied before the call returns.
        let chosen = unsafe { CStr::from_ptr(path) }.to_str().map(str::to_owned);
        reply(match chosen {
            Ok(path) => PickerOutcome::Chosen(path),
            Err(_) => PickerOutcome::Unavailable,
        });
    }

    pub(super) fn present(window: &tauri::WebviewWindow, reply: PickerReply) {
        let target = window.clone();
        // A failed dispatch drops `reply`, which reports the chooser unavailable.
        let _ = window.run_on_main_thread(move || {
            let Ok(ns_window) = target.ns_window() else {
                reply(PickerOutcome::Unavailable);
                return;
            };
            let context = Box::into_raw(Box::new(reply)).cast::<c_void>();
            // SAFETY: on the main thread with a live NSWindow.
            let presented = unsafe {
                maia_present_folder_picker(
                    ns_window,
                    FOLDER_PICK_WINDOW_SECONDS,
                    context,
                    folder_picked,
                )
            };
            if presented != 1 {
                // SAFETY: the sheet was not shown, so the callback never owns it.
                let reply = unsafe { Box::from_raw(context.cast::<PickerReply>()) };
                reply(PickerOutcome::Unavailable);
            }
        });
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::{PickerOutcome, PickerReply};

    /// No reviewed native chooser exists here yet; the page offers the path field.
    pub(super) fn present(_window: &tauri::WebviewWindow, reply: PickerReply) {
        reply(PickerOutcome::Unavailable);
    }
}

impl FolderSurface for WindowFolderSurface {
    fn present(&self, reply: PickerReply) {
        platform::present(&self.window, reply);
    }
}

/// Shows the system folder chooser on the trusted Maia window and answers
/// the chosen folder's absolute path, or `null` when the person cancels.
#[tauri::command]
pub async fn folder_pick(
    window: WebviewWindow,
    gate: State<'_, FolderPickerGate>,
) -> Result<FolderPick, BridgeError> {
    validate_window(&window)?;
    gate.pick(&WindowFolderSurface { window }).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Answers every chooser with a fixed outcome, or drops the reply when none.
    struct ScriptedSurface(Mutex<Option<PickerOutcome>>);

    impl FolderSurface for ScriptedSurface {
        fn present(&self, reply: PickerReply) {
            if let Some(outcome) = self.0.lock().expect("outcome").take() {
                reply(outcome);
            }
        }
    }

    fn pick(
        gate: &FolderPickerGate,
        outcome: Option<PickerOutcome>,
    ) -> Result<FolderPick, BridgeError> {
        let surface = ScriptedSurface(Mutex::new(outcome));
        tauri::async_runtime::block_on(gate.pick(&surface))
    }

    fn reason(result: Result<FolderPick, BridgeError>) -> BridgeErrorReason {
        result.expect_err("a refusal").reason
    }

    #[test]
    fn a_chosen_folder_answers_its_path_and_a_cancel_answers_none() {
        let gate = FolderPickerGate::default();
        assert_eq!(
            pick(&gate, Some(PickerOutcome::Chosen("/code/web".into()))).expect("a folder"),
            FolderPick {
                path: Some("/code/web".into())
            }
        );
        assert_eq!(
            pick(&gate, Some(PickerOutcome::Cancelled)).expect("a cancel"),
            FolderPick { path: None }
        );
        assert_eq!(
            serde_json::to_value(FolderPick { path: None }).expect("json"),
            serde_json::json!({ "path": null })
        );
    }

    #[test]
    fn an_unavailable_or_dropped_chooser_is_a_typed_refusal_and_frees_the_slot() {
        let gate = FolderPickerGate::default();
        assert!(matches!(
            reason(pick(&gate, Some(PickerOutcome::Unavailable))),
            BridgeErrorReason::PlatformUnsupported
        ));
        assert!(matches!(
            reason(pick(&gate, None)),
            BridgeErrorReason::PlatformUnsupported
        ));
        assert!(pick(&gate, Some(PickerOutcome::Cancelled)).is_ok());
    }

    #[test]
    fn a_path_maia_cannot_use_is_never_answered() {
        let gate = FolderPickerGate::default();
        let too_long = format!("/{}", "a".repeat(MAX_FOLDER_PATH_CHARACTERS));
        for path in [
            "code/web".to_owned(),
            "/code/\nweb".to_owned(),
            "/code\0".to_owned(),
            too_long,
        ] {
            assert!(matches!(
                reason(pick(&gate, Some(PickerOutcome::Chosen(path)))),
                BridgeErrorReason::ResponseInvalid
            ));
        }
        let longest = format!("/{}", "a".repeat(MAX_FOLDER_PATH_CHARACTERS - 1));
        assert!(pick(&gate, Some(PickerOutcome::Chosen(longest))).is_ok());
    }

    #[test]
    fn a_second_chooser_is_refused_while_one_is_open() {
        struct HeldSurface(Mutex<Option<PickerReply>>);
        impl FolderSurface for HeldSurface {
            fn present(&self, reply: PickerReply) {
                *self.0.lock().expect("held") = Some(reply);
            }
        }
        let gate = Arc::new(FolderPickerGate::default());
        let held = Arc::new(HeldSurface(Mutex::new(None)));
        let first = {
            let (gate, held) = (Arc::clone(&gate), Arc::clone(&held));
            std::thread::spawn(move || tauri::async_runtime::block_on(gate.pick(held.as_ref())))
        };
        while held.0.lock().expect("held").is_none() {
            std::thread::yield_now();
        }
        assert!(matches!(
            reason(pick(&gate, Some(PickerOutcome::Cancelled))),
            BridgeErrorReason::Saturated
        ));
        let reply = held
            .0
            .lock()
            .expect("held")
            .take()
            .expect("the open chooser");
        reply(PickerOutcome::Chosen("/code/web".into()));
        assert!(first.join().expect("first chooser").is_ok());
        assert!(pick(&gate, Some(PickerOutcome::Cancelled)).is_ok());
    }
}
