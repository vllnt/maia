mod interaction_request;
mod node_methods;
mod observation_bridge;
mod os_microphone;
mod presentation_request;
mod renderer_origin;
mod terminal_bridge;
mod voice_bridge;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(terminal_bridge::DesktopNodeContext::discover())
        .manage(voice_bridge::DesktopVoiceContext::discover())
        .manage(observation_bridge::ObservationRegistry::default())
        .invoke_handler(tauri::generate_handler![
            terminal_bridge::terminal_request,
            terminal_bridge::terminal_cancel,
            terminal_bridge::node_status,
            observation_bridge::observation_subscribe,
            observation_bridge::observation_cancel,
            voice_bridge::voice_realtime_token,
            os_microphone::microphone_permission
        ])
        .run(tauri::generate_context!())
        .expect("failed to run Maia Desktop");
}
