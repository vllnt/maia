mod native_confirmation;
mod node_bridge;
mod node_methods;
mod observation_bridge;
mod os_microphone;
mod renderer_origin;
mod voice_bridge;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(node_bridge::DesktopNodeContext::discover())
        .manage(voice_bridge::DesktopVoiceContext::discover())
        .manage(observation_bridge::ObservationRegistry::default())
        .manage(native_confirmation::NativeConfirmationGate::default())
        .invoke_handler(tauri::generate_handler![
            node_bridge::node_request,
            node_bridge::node_cancel,
            node_bridge::node_status,
            observation_bridge::observation_subscribe,
            observation_bridge::observation_cancel,
            voice_bridge::voice_realtime_token,
            os_microphone::microphone_permission
        ])
        .run(tauri::generate_context!())
        .expect("failed to run Maia Desktop");
}
