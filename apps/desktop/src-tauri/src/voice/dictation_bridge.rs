//! On-device dictation for the composer: platform input like the keyboard.
//!
//! The trusted renderer starts, finishes or cancels one recognizer session
//! and receives its events on a Channel. Recognition runs on device with no
//! server fallback; audio never leaves the native recognizer and nothing is
//! stored. The renderer receives bounded text and a level, never audio.

use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{ipc::Channel, State, WebviewWindow};

use crate::shell::renderer_origin::is_trusted_renderer_window;

#[cfg(all(test, target_os = "macos"))]
#[path = "dictation_live_fixture.rs"]
mod dictation_live_fixture;

/// The renderer's bound on a transcript; longer text is cut on a character boundary.
const MAX_TEXT_BYTES: usize = 4096;

/// What the renderer receives, in order, until one final or error event.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DictationEvent {
    Ended { reason: &'static str },
    Error { reason: &'static str },
    Final { text: String },
    Level { level: f32 },
    Partial { text: String },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DictationBridgeErrorReason {
    Busy,
    LocaleInvalid,
    #[cfg(not(target_os = "macos"))]
    PlatformUnsupported,
    RequestDenied,
}

#[derive(Debug, Serialize)]
pub struct DictationBridgeError {
    reason: DictationBridgeErrorReason,
    message: &'static str,
}

impl DictationBridgeError {
    fn new(reason: DictationBridgeErrorReason, message: &'static str) -> Self {
        Self { reason, message }
    }
}

/// Admits one session at a time across the app.
#[derive(Default)]
pub struct DictationGate {
    active: Arc<Mutex<bool>>,
}

impl DictationGate {
    fn acquire(&self) -> Result<Arc<Mutex<bool>>, DictationBridgeError> {
        let busy = || {
            DictationBridgeError::new(
                DictationBridgeErrorReason::Busy,
                "Dictation is already running.",
            )
        };
        let mut active = self.active.lock().map_err(|_| busy())?;
        if *active {
            return Err(busy());
        }
        *active = true;
        Ok(self.active.clone())
    }
}

fn release(active: &Mutex<bool>) {
    if let Ok(mut active) = active.lock() {
        *active = false;
    }
}

fn denied() -> DictationBridgeError {
    DictationBridgeError::new(
        DictationBridgeErrorReason::RequestDenied,
        "Dictation denied this window or origin.",
    )
}

/// `auto` follows the system language; otherwise one of the reviewed locales.
fn native_locale(locale: &str) -> Result<Option<&'static str>, DictationBridgeError> {
    match locale {
        "auto" => Ok(None),
        "en-US" => Ok(Some("en-US")),
        "fr-FR" => Ok(Some("fr-FR")),
        _ => Err(DictationBridgeError::new(
            DictationBridgeErrorReason::LocaleInvalid,
            "Dictation supports auto, en-US and fr-FR.",
        )),
    }
}

fn admit(trusted: bool, locale: &str) -> Result<Option<&'static str>, DictationBridgeError> {
    if !trusted {
        return Err(denied());
    }
    native_locale(locale)
}

fn bounded_text(text: &str) -> String {
    if text.len() <= MAX_TEXT_BYTES {
        return text.to_owned();
    }
    let mut end = MAX_TEXT_BYTES;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

fn bounded_level(level: f64) -> f32 {
    if level.is_finite() {
        ((level.clamp(0.0, 1.0) * 100.0).round() / 100.0) as f32
    } else {
        0.0
    }
}

/// One native callback, as the renderer event it forwards and whether it
/// ends the session. Cancellation forwards nothing: the renderer asked for it.
fn native_event(
    kind: i32,
    code: i32,
    level: f64,
    text: Option<&str>,
) -> (Option<DictationEvent>, bool) {
    let text = || bounded_text(text.unwrap_or(""));
    match kind {
        0 => (
            Some(DictationEvent::Level {
                level: bounded_level(level),
            }),
            false,
        ),
        1 => (Some(DictationEvent::Partial { text: text() }), false),
        2 => (Some(DictationEvent::Final { text: text() }), true),
        3 => (Some(DictationEvent::Ended { reason: "silence" }), false),
        4 => (Some(DictationEvent::Ended { reason: "limit" }), false),
        5 => (
            Some(DictationEvent::Error {
                reason: match code {
                    1 => "permission_denied",
                    2 => "no_microphone",
                    4 => "language_unsupported",
                    _ => "engine_unavailable",
                },
            }),
            true,
        ),
        6 => (None, true),
        _ => (
            Some(DictationEvent::Error {
                reason: "engine_unavailable",
            }),
            true,
        ),
    }
}

/// What a running session owns: its renderer channel and the gate it holds.
struct Session {
    active: Arc<Mutex<bool>>,
    events: Channel<DictationEvent>,
}

impl Session {
    /// Forwards one event; a terminal one frees the gate first, so the
    /// renderer may start again as soon as it sees the event.
    fn deliver(&self, event: Option<DictationEvent>, terminal: bool) {
        if terminal {
            release(&self.active);
        }
        if let Some(event) = event {
            let _ = self.events.send(event);
        }
    }
}

#[cfg(target_os = "macos")]
mod native {
    use std::ffi::{c_char, c_int, c_void, CStr, CString};

    use super::{native_event, release, Session};

    extern "C" {
        fn maia_dictation_start(
            locale: *const c_char,
            context: *mut c_void,
            event: extern "C" fn(*mut c_void, c_int, c_int, f64, *const c_char),
        ) -> c_int;
        fn maia_dictation_finish();
        fn maia_dictation_cancel();
    }

    /// The shim calls this on its queue until exactly one terminal event,
    /// which hands the boxed session back for dropping.
    extern "C" fn on_event(
        context: *mut c_void,
        kind: c_int,
        code: c_int,
        level: f64,
        text: *const c_char,
    ) {
        if context.is_null() {
            return;
        }
        let text = (!text.is_null()).then(|| {
            unsafe { CStr::from_ptr(text) }
                .to_string_lossy()
                .into_owned()
        });
        let (event, terminal) = native_event(kind, code, level, text.as_deref());
        if terminal {
            let session = unsafe { Box::from_raw(context.cast::<Session>()) };
            session.deliver(event, true);
        } else {
            let session = unsafe { &*context.cast::<Session>() };
            session.deliver(event, false);
        }
    }

    /// Returns whether the shim admitted the session.
    pub(super) fn start(locale: Option<&'static str>, session: Session) -> bool {
        let locale = locale.and_then(|value| CString::new(value).ok());
        let active = session.active.clone();
        let context = Box::into_raw(Box::new(session)).cast::<c_void>();
        let started = unsafe {
            maia_dictation_start(
                locale
                    .as_ref()
                    .map_or(std::ptr::null(), |value| value.as_ptr()),
                context,
                on_event,
            )
        } == 1;
        if !started {
            // Never called back: the session is still ours to drop.
            drop(unsafe { Box::from_raw(context.cast::<Session>()) });
            release(&active);
        }
        started
    }

    pub(super) fn finish() {
        unsafe { maia_dictation_finish() }
    }

    pub(super) fn cancel() {
        unsafe { maia_dictation_cancel() }
    }
}

#[cfg(target_os = "macos")]
fn start_native(
    locale: Option<&'static str>,
    session: Session,
) -> Result<(), DictationBridgeError> {
    if native::start(locale, session) {
        Ok(())
    } else {
        Err(DictationBridgeError::new(
            DictationBridgeErrorReason::Busy,
            "Dictation is already running.",
        ))
    }
}

#[cfg(not(target_os = "macos"))]
fn start_native(
    _locale: Option<&'static str>,
    session: Session,
) -> Result<(), DictationBridgeError> {
    release(&session.active);
    Err(DictationBridgeError::new(
        DictationBridgeErrorReason::PlatformUnsupported,
        "On-device dictation is not available on this platform.",
    ))
}

/// Ends any session when the renderer reloads or its window closes: the new
/// page cannot see or stop it, and the microphone must not stay open.
pub fn renderer_gone() {
    #[cfg(target_os = "macos")]
    native::cancel();
}

#[tauri::command]
pub async fn dictation_start(
    window: WebviewWindow,
    gate: State<'_, DictationGate>,
    locale: String,
    events: Channel<DictationEvent>,
) -> Result<(), DictationBridgeError> {
    let locale = admit(is_trusted_renderer_window(&window), &locale)?;
    let active = gate.acquire()?;
    start_native(locale, Session { active, events })
}

#[tauri::command]
pub async fn dictation_finish(window: WebviewWindow) -> Result<(), DictationBridgeError> {
    if !is_trusted_renderer_window(&window) {
        return Err(denied());
    }
    #[cfg(target_os = "macos")]
    native::finish();
    Ok(())
}

#[tauri::command]
pub async fn dictation_cancel(window: WebviewWindow) -> Result<(), DictationBridgeError> {
    if !is_trusted_renderer_window(&window) {
        return Err(denied());
    }
    #[cfg(target_os = "macos")]
    native::cancel();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use tauri::ipc::InvokeResponseBody;

    fn recording_channel() -> (Channel<DictationEvent>, Arc<Mutex<Vec<Value>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(text) = body {
                sink.lock()
                    .unwrap()
                    .push(serde_json::from_str(&text).unwrap());
            }
            Ok(())
        });
        (channel, seen)
    }

    #[test]
    fn an_untrusted_window_is_denied_before_any_locale_or_session() {
        let error = admit(false, "en-US").unwrap_err();
        assert_eq!(error.reason, DictationBridgeErrorReason::RequestDenied);
        assert_eq!(admit(true, "auto").unwrap(), None);
    }

    #[test]
    fn only_the_reviewed_locales_are_admitted() {
        assert_eq!(native_locale("auto").unwrap(), None);
        assert_eq!(native_locale("en-US").unwrap(), Some("en-US"));
        assert_eq!(native_locale("fr-FR").unwrap(), Some("fr-FR"));
        for rejected in ["", "en", "fr", "de-DE", "EN-us", "en-US\0", "auto "] {
            assert_eq!(
                native_locale(rejected).unwrap_err().reason,
                DictationBridgeErrorReason::LocaleInvalid
            );
        }
    }

    #[test]
    fn one_session_at_a_time_until_its_terminal_event() {
        let gate = DictationGate::default();
        let first = gate.acquire().unwrap();
        assert_eq!(
            gate.acquire().unwrap_err().reason,
            DictationBridgeErrorReason::Busy
        );
        let (events, seen) = recording_channel();
        let session = Session {
            active: first,
            events,
        };
        let (partial, terminal) = native_event(1, 0, 0.0, Some("Please"));
        session.deliver(partial, terminal);
        assert!(gate.acquire().is_err());
        let (last, terminal) = native_event(2, 0, 0.0, Some("Please open"));
        session.deliver(last, terminal);
        let again = gate.acquire().unwrap();
        release(&again);
        assert_eq!(seen.lock().unwrap().len(), 2);
    }

    #[test]
    fn cancellation_frees_the_gate_and_forwards_nothing() {
        let gate = DictationGate::default();
        let (events, seen) = recording_channel();
        let session = Session {
            active: gate.acquire().unwrap(),
            events,
        };
        let (event, terminal) = native_event(6, 0, 0.0, None);
        assert!(terminal);
        session.deliver(event, terminal);
        assert!(seen.lock().unwrap().is_empty());
        assert!(gate.acquire().is_ok());
    }

    #[test]
    fn transcripts_are_bounded_on_a_character_boundary() {
        let long = "é".repeat(MAX_TEXT_BYTES);
        let bounded = bounded_text(&long);
        assert_eq!(bounded.len(), MAX_TEXT_BYTES);
        let odd = format!("a{}", "é".repeat(MAX_TEXT_BYTES));
        assert_eq!(bounded_text(&odd).len(), MAX_TEXT_BYTES - 1);
        assert_eq!(bounded_text("short"), "short");
        assert_eq!(bounded_level(0.456), 0.46);
        assert_eq!(bounded_level(4.0), 1.0);
        assert_eq!(bounded_level(-1.0), 0.0);
        assert_eq!(bounded_level(f64::NAN), 0.0);
    }

    #[test]
    fn events_reach_the_renderer_in_the_client_core_format() {
        let (events, seen) = recording_channel();
        let gate = DictationGate::default();
        let session = Session {
            active: gate.acquire().unwrap(),
            events,
        };
        for (kind, code, level, text) in [
            (0, 0, 0.5, None),
            (1, 0, 0.0, Some("Ouvre")),
            (3, 0, 0.0, None),
            (4, 0, 0.0, None),
            (5, 1, 0.0, None),
        ] {
            let (event, _) = native_event(kind, code, level, text);
            session.deliver(event, false);
        }
        for (code, reason) in [
            (2, "no_microphone"),
            (3, "engine_unavailable"),
            (4, "language_unsupported"),
            (99, "engine_unavailable"),
        ] {
            assert_eq!(
                native_event(5, code, 0.0, None),
                (Some(DictationEvent::Error { reason }), true)
            );
        }
        assert_eq!(
            native_event(42, 0, 0.0, None),
            (
                Some(DictationEvent::Error {
                    reason: "engine_unavailable"
                }),
                true
            )
        );
        let (last, terminal) = native_event(2, 0, 0.0, Some("Ouvre la liste."));
        session.deliver(last, terminal);
        assert_eq!(
            *seen.lock().unwrap(),
            vec![
                json!({ "kind": "level", "level": 0.5 }),
                json!({ "kind": "partial", "text": "Ouvre" }),
                json!({ "kind": "ended", "reason": "silence" }),
                json!({ "kind": "ended", "reason": "limit" }),
                json!({ "kind": "error", "reason": "permission_denied" }),
                json!({ "kind": "final", "text": "Ouvre la liste." }),
            ]
        );
    }
}
