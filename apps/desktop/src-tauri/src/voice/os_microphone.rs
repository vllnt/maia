use serde::Serialize;
use tauri::WebviewWindow;

use crate::shell::renderer_origin::is_trusted_renderer_window;
use crate::voice::voice_bridge::VoiceBridgeErrorReason;

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MicrophonePermissionState {
    Authorized,
    Denied,
    Unavailable,
}

#[derive(Debug, Serialize)]
pub struct MicrophonePermission {
    state: MicrophonePermissionState,
}

#[derive(Debug, Serialize)]
pub struct MicrophonePermissionError {
    reason: VoiceBridgeErrorReason,
    message: &'static str,
}

#[cfg(target_os = "macos")]
extern "C" {
    fn maia_macos_request_microphone() -> i32;
}

#[cfg(target_os = "macos")]
fn request_os_microphone() -> MicrophonePermissionState {
    match unsafe { maia_macos_request_microphone() } {
        1 => MicrophonePermissionState::Authorized,
        0 => MicrophonePermissionState::Denied,
        _ => MicrophonePermissionState::Unavailable,
    }
}

#[cfg(target_os = "linux")]
fn request_os_microphone() -> MicrophonePermissionState {
    MicrophonePermissionState::Authorized
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn request_os_microphone() -> MicrophonePermissionState {
    MicrophonePermissionState::Unavailable
}

#[tauri::command]
pub async fn microphone_permission(
    window: WebviewWindow,
) -> Result<MicrophonePermission, MicrophonePermissionError> {
    if !is_trusted_renderer_window(&window) {
        return Err(MicrophonePermissionError {
            reason: VoiceBridgeErrorReason::RequestDenied,
            message: "Microphone permission denied this window or origin.",
        });
    }
    let state = std::thread::spawn(request_os_microphone)
        .join()
        .unwrap_or(MicrophonePermissionState::Unavailable);
    Ok(MicrophonePermission { state })
}
